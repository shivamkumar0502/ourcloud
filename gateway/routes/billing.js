import express from 'express';
import { Account, Payment } from '../db.js';
import { requireOwner } from '../session.js';
import { rateLimit } from '../rateLimit.js';
import { EXTRA, PLANS, planOf, purchase } from '../plans.js';
import { forgetAnswer } from '../usage.js';
import { capturedPayment, checkoutSignatureOk, createOrder, paymentsEnabled, webhookSignatureOk } from '../razorpay.js';

// ---------- Give the customer what they paid for, exactly once ----------
// Called by the browser AND by the webhook, often at the same moment, in any order.
export async function activate(orderId, payment) {
  const order = await Payment.findOne({ orderId });
  if (!order) throw new Error(`Unknown order ${orderId}`);
  if (payment.status !== 'captured' || payment.order_id !== orderId
    || payment.amount !== order.amount || payment.currency !== 'INR') {
    throw new Error(`Payment ${payment.id} does not match order ${orderId}`);
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const account = await Account.findOne({ cloudName: order.cloudName });
    if (!account) throw new Error(`Account ${order.cloudName} is gone`);
    if (order.plan === 'extra' && !account.paidOrders?.includes(orderId)) {
      const result = await Account.updateOne({ _id: account._id, paidOrders: { $ne: orderId } }, { $inc: { extraBytes: order.gb * 1024 ** 3 }, $push: { paidOrders: orderId } });
      if (result.modifiedCount === 0) continue;
      console.log(`Paid: ${order.cloudName} → ${order.gb} GB extra`);
    } else if (!account.paidOrders?.includes(orderId)) {
      const change = purchase(account, order.plan, order.period);
      // A cheaper plan paid while a bigger one runs (two open tabs): keep the money's worth, as days of the bigger plan
      const end = change.error
        ? { plan: account.plan, planExpiresAt: new Date(account.planExpiresAt.getTime()
          + (order.amount / 100 / PLANS[account.plan].monthly) * 30 * 24 * 3600 * 1000) }
        : change;
      // Only if nobody changed the account since we read it
      const result = await Account.updateOne(
        { _id: account._id, paidOrders: { $ne: orderId }, planExpiresAt: account.planExpiresAt ?? null },
        { $set: end, $push: { paidOrders: orderId } },
      );
      if (result.modifiedCount === 0) continue;
      console.log(`Paid: ${order.cloudName} → ${end.plan} until ${end.planExpiresAt.toISOString().slice(0, 10)}`);
    }
    await Payment.updateOne({ orderId }, { status: 'paid', paymentId: payment.id, $min: { paidAt: new Date() } });
    forgetAnswer(order.cloudName);
    return;
  }
  throw new Error(`Could not activate ${orderId}, too busy`);
}

// ---------- Webhook: Razorpay tells us directly, even if the customer closed the browser ----------
// Must see the RAW body: the signature is over the exact bytes. So it is mounted before every JSON parser.
export const billingWebhook = express.Router();
billingWebhook.post('/billing/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !webhookSignatureOk(req.body, req.headers['x-razorpay-signature'])) {
    return res.status(400).json({ error: 'Invalid signature' });
  }
  const { event, payload } = JSON.parse(req.body.toString());
  const payment = payload?.payment?.entity;
  // Orders of other products in the same Razorpay account are not ours: answer 200, so they are not sent again
  if ((event === 'payment.captured' || event === 'order.paid') && payment?.order_id && await Payment.exists({ orderId: payment.order_id })) {
    try {
      await activate(payment.order_id, payment);
    } catch (error) {
      console.log(`Webhook ${event}: ${error.message}`);
      return res.status(500).json({ error: 'Try again' });     // Razorpay repeats it for about a day
    }
  }
  res.json({ ok: true });
});

// ---------- For the dashboard ----------
export const billingRouter = express.Router();
billingRouter.use(express.json());

billingRouter.get('/billing', requireOwner, async (req, res) => {
  const payments = await Payment.find({ cloudName: req.cloudName, status: 'paid' }).sort({ paidAt: -1 }).limit(24).lean();
  res.json({
    enabled: paymentsEnabled(),
    testMode: (process.env.RAZORPAY_KEY_ID ?? '').startsWith('rzp_test_'),
    plan: planOf(req.account).id,
    expiresAt: req.account.planExpiresAt,
    payments: payments.map((p) => ({ paymentId: p.paymentId, plan: p.plan, period: p.period, gb: p.gb, rupees: p.amount / 100, paidAt: p.paidAt })),
  });
});

billingRouter.post('/billing/order', requireOwner, rateLimit('order', { max: 20, seconds: 3600, by: (req) => req.cloudName }), async (req, res) => {
  const { plan, period } = req.body ?? {};
  const extra = plan === 'extra';
  // hasOwn: "constructor" and friends are not plans
  if (!extra && (typeof plan !== 'string' || !Object.hasOwn(PLANS, plan) || plan === 'free' || !['monthly', 'yearly'].includes(period))) {
    return res.status(400).json({ error: 'Choose a plan, monthly or yearly' });
  }
  if (!paymentsEnabled()) return res.status(503).json({ error: 'Payments are not set up yet' });
  if (extra && planOf(req.account).id === 'free') return res.status(409).json({ error: 'Extra streaming is for paid plans. Choose a plan first' });
  const { error } = extra ? {} : purchase(req.account, plan, period);
  if (error) return res.status(409).json({ error });

  const amount = (extra ? EXTRA.rupees : PLANS[plan][period]) * 100;                    // paise. The price NEVER comes from the browser.
  let order;
  try {
    order = await createOrder({ amount, currency: 'INR', receipt: `${req.cloudName.slice(0, 20)}-${Date.now()}`, notes: { cloudName: req.cloudName, plan, ...(!extra && { period }) } });
  } catch (problem) {
    console.log(problem.message);
    return res.status(502).json({ error: 'The payment service does not answer. Please try again in a moment' });
  }
  await Payment.create({ cloudName: req.cloudName, plan, ...(extra ? { gb: EXTRA.gb } : { period }), amount, orderId: order.id });
  res.status(201).json({ orderId: order.id, amount, currency: 'INR', keyId: process.env.RAZORPAY_KEY_ID, email: req.account.email, name: extra ? `${EXTRA.gb} GB extra streaming` : `${PLANS[plan].name} plan` });
});

billingRouter.post('/billing/verify', requireOwner, async (req, res) => {
  const { orderId, paymentId, signature } = req.body ?? {};
  if (![orderId, paymentId, signature].every((v) => typeof v === 'string' && v)) return res.status(400).json({ error: 'Incomplete payment details' });
  const order = await Payment.findOne({ orderId, cloudName: req.cloudName });
  if (!order || !paymentsEnabled() || !checkoutSignatureOk(orderId, paymentId, signature)) {
    return res.status(400).json({ error: 'This payment could not be confirmed' });
  }
  try {
    await activate(orderId, await capturedPayment(paymentId));
  } catch (error) {
    console.log(`Verify: ${error.message}`);
    return res.status(502).json({ error: 'Your payment is still being confirmed. Your plan starts by itself in a few minutes' });
  }
  res.json({ ok: true });
});
