// Needs no MongoDB, Redis, Kafka or Razorpay.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';

Object.assign(process.env, {
  MASTER_KEY: '0'.repeat(64), JWT_SECRET: 'test-secret', KAFKA_BROKER: 'localhost:1',
  RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'key-secret', RAZORPAY_WEBHOOK_SECRET: 'hook-secret',
});
const DAY = 24 * 3600 * 1000;
const hmac = (text, key) => crypto.createHmac('sha256', key).update(text).digest('hex');

// A tiny Razorpay
const payments = new Map();
const orders = [];
const razorpay = http.createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  const [, id, action] = req.url.split('/').filter(Boolean);
  if (req.url === '/orders') { orders.push(JSON.parse(body)); return res.end(JSON.stringify({ id: `order_${orders.length}` })); }
  const payment = payments.get(id);
  if (action === 'capture') payment.status = 'captured';
  res.statusCode = payment ? 200 : 400;
  res.end(JSON.stringify(payment ?? { error: { description: 'no such payment' } }));
}).listen(0);
await new Promise((resolve) => razorpay.once('listening', resolve));
process.env.RAZORPAY_API_URL = `http://localhost:${razorpay.address().port}`;

const { Account, Payment, Usage } = await import('../db.js');
const { redis } = await import('../cluster.js');
const { createLoginToken } = await import('../session.js');
const { planOf, purchase } = await import('../plans.js');
const { countBytes, flushUsage, forgetAnswer, mayStream } = await import('../usage.js');
const { billingRouter, billingWebhook } = await import('../routes/billing.js');

let account;
let order;
let server;
let base;
before(async () => {
  server = express().use(billingWebhook).use(billingRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.close(); razorpay.close(); });
beforeEach(() => {
  mock.restoreAll();
  orders.length = 0;
  payments.clear();
  account = { _id: 'a1', cloudName: 'aman-app', email: 'a@b.c', tokenVersion: 0, paidOrders: [] };
  order = { cloudName: 'aman-app', orderId: 'order_1', plan: 'starter', period: 'monthly', amount: 29900 };
  payments.set('pay_1', { id: 'pay_1', order_id: 'order_1', amount: 29900, currency: 'INR', status: 'captured' });
  mock.method(console, 'log', () => {});
  mock.method(redis, 'incr', async () => 1);
  mock.method(redis, 'expire', async () => {});
  mock.method(Account, 'findOne', async () => ({ ...account, paidOrders: [...account.paidOrders] }));
  // behaves like MongoDB: changes the account only if the filter still fits
  mock.method(Account, 'updateOne', async (filter, change) => {
    const same = (account.planExpiresAt ?? null) === filter.planExpiresAt;
    if (!same || account.paidOrders.includes(filter.paidOrders.$ne)) return { modifiedCount: 0 };
    Object.assign(account, change.$set);
    account.paidOrders.push(change.$push.paidOrders);
    return { modifiedCount: 1 };
  });
  mock.method(Payment, 'findOne', async (filter) => (filter.orderId === 'order_1' && (!filter.cloudName || filter.cloudName === order.cloudName) ? order : null));
  mock.method(Payment, 'exists', async (filter) => filter.orderId === 'order_1');
  mock.method(Payment, 'create', async () => {});
  mock.method(Payment, 'updateOne', async () => {});
});
const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${createLoginToken(account).token}` },
  body: JSON.stringify(body),
});
const verify = (change = {}) => post('/billing/verify', { orderId: 'order_1', paymentId: 'pay_1', signature: hmac('order_1|pay_1', 'key-secret'), ...change });
const webhook = (body, key = 'hook-secret') => {
  const text = JSON.stringify(body);
  return fetch(`${base}/billing/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': hmac(text, key) }, body: text });
};
const captured = () => ({ event: 'payment.captured', payload: { payment: { entity: payments.get('pay_1') } } });
const daysLeft = () => Math.round((account.planExpiresAt - Date.now()) / DAY);

test('the price comes from us, never from the browser', async () => {
  const res = await post('/billing/order', { plan: 'pro', period: 'yearly', amount: 1 });
  assert.equal(res.status, 201);
  assert.equal(orders[0].amount, 999000);
  assert.equal((await post('/billing/order', { plan: 'business', period: 'monthly' })).status, 201);
  assert.equal(orders[1].amount, 399900);
  assert.ok(orders[0].receipt.length <= 40);
  for (const plan of ['free', 'constructor', undefined, { $ne: 1 }]) assert.equal((await post('/billing/order', { plan, period: 'monthly' })).status, 400);
});

test('a correct payment starts the plan', async () => {
  assert.equal((await verify()).status, 200);
  assert.equal(account.plan, 'starter');
  assert.equal(daysLeft(), 30);
});

test('a wrong signature gives nothing', async () => {
  assert.equal((await verify({ signature: 'x'.repeat(64) })).status, 400);
  assert.equal((await verify({ signature: hmac('order_1|pay_1', 'other') })).status, 400);
  assert.equal((await webhook(captured(), 'wrong')).status, 400);
  assert.equal(account.plan, undefined);
});

test('an order of somebody else cannot be used', async () => {
  order.cloudName = 'someone-else';
  assert.equal((await verify()).status, 400);
});

test('a payment with another amount, order or state gives nothing', async () => {
  for (const change of [{ amount: 100 }, { order_id: 'order_2' }, { currency: 'USD' }, { status: 'failed' }]) {
    payments.set('pay_1', { id: 'pay_1', order_id: 'order_1', amount: 29900, currency: 'INR', status: 'captured', ...change });
    assert.equal((await verify()).status, 502, JSON.stringify(change));
  }
  assert.equal(account.plan, undefined);
});

test('an authorized payment is captured first', async () => {
  payments.get('pay_1').status = 'authorized';
  assert.equal((await verify()).status, 200);
  assert.equal(payments.get('pay_1').status, 'captured');
});

test('browser and webhook together, and repeated webhooks, count once', async () => {
  const results = await Promise.all([verify(), webhook(captured()), webhook(captured()), verify()]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200]);
  await webhook({ ...captured(), event: 'order.paid' });
  assert.equal(daysLeft(), 30);
  assert.deepEqual(account.paidOrders, ['order_1']);
});

test('the webhook works alone, asks for a retry on errors, and ignores foreign orders', async () => {
  mock.method(Payment, 'updateOne', async () => { throw new Error('MongoDB is down'); });
  assert.equal((await webhook(captured())).status, 500);
  mock.method(Payment, 'updateOne', async () => {});
  assert.equal((await webhook(captured())).status, 200);
  assert.equal(daysLeft(), 30);
  assert.equal((await webhook({ event: 'payment.captured', payload: { payment: { entity: { order_id: 'order_x' } } } })).status, 200);
});

test('renewing keeps the paid days, upgrading converts them, downgrading waits', () => {
  const now = Date.now();
  const starter = { plan: 'starter', planExpiresAt: new Date(now + 10 * DAY) };
  const days = (result) => Math.round((result.planExpiresAt - now) / DAY);
  assert.equal(days(purchase(starter, 'starter', 'monthly', now)), 40);
  assert.equal(days(purchase(starter, 'pro', 'monthly', now)), 33);            // 10 days × 299 / 999 = 3 days
  assert.match(purchase({ ...starter, plan: 'pro' }, 'starter', 'monthly', now).error, /paid until/);
  assert.equal(days(purchase({ plan: 'pro', planExpiresAt: new Date(now - DAY) }, 'starter', 'yearly', now)), 365);
});

test('a plan ends 7 days after the last paid day', () => {
  const paid = { plan: 'pro', planExpiresAt: new Date(Date.now() - 6 * DAY) };
  assert.equal(planOf(paid).id, 'pro');
  assert.equal(planOf({ ...paid, planExpiresAt: new Date(Date.now() - 8 * DAY) }).id, 'free');
  assert.equal(planOf({}).id, 'free');
});

test('streaming stops at the limit on Free, and 20% later on paid plans', async () => {
  const GB = 1024 ** 3;
  let used = 0;
  mock.method(Usage, 'findOne', () => ({ lean: async () => ({ bytes: used }) }));
  const ask = () => { forgetAnswer('aman-app'); return mayStream('aman-app'); };
  used = 19 * GB; assert.equal(await ask(), true);
  used = 21 * GB; assert.equal(await ask(), false);
  Object.assign(account, { plan: 'starter', planExpiresAt: new Date(Date.now() + DAY) });
  used = 89 * GB; assert.equal(await ask(), true);
  used = 91 * GB; assert.equal(await ask(), false);
});

test('counted bytes survive a database error', async () => {
  let saved = 0;
  mock.method(Usage, 'updateOne', async () => { throw new Error('down'); });
  countBytes('aman-app', 100);
  await flushUsage();
  countBytes('aman-app', 50);
  mock.method(Usage, 'updateOne', async (_, change) => { saved += change.$inc.bytes; });
  await flushUsage();
  await flushUsage();
  assert.equal(saved, 150);
});

test('extra streaming: only for paid plans, counted once, at our price', async () => {
  assert.equal((await post('/billing/order', { plan: 'extra' })).status, 409);
  Object.assign(account, { plan: 'starter', planExpiresAt: new Date(Date.now() + DAY), extraBytes: 0 });
  const created = mock.method(Payment, 'create', async () => {});
  assert.equal((await post('/billing/order', { plan: 'extra', gb: 9999, amount: 1 })).status, 201);
  assert.equal(orders[0].amount, 39900);
  assert.equal(created.mock.calls[0].arguments[0].gb, 100);

  Object.assign(order, { plan: 'extra', gb: 100, amount: 39900 });
  payments.get('pay_1').amount = 39900;
  mock.method(Account, 'updateOne', async (filter, change) => {
    if (account.paidOrders.includes(filter.paidOrders.$ne)) return { modifiedCount: 0 };
    account.paidOrders.push(change.$push.paidOrders);
    account.extraBytes += change.$inc.extraBytes;
    return { modifiedCount: 1 };
  });
  assert.deepEqual((await Promise.all([verify(), webhook(captured()), verify()])).map((r) => r.status), [200, 200, 200]);
  assert.equal(account.extraBytes, 100 * 1024 ** 3);
  assert.equal(account.plan, 'starter');
});

test('extra streaming is used only beyond the plan, and never for older traffic', async () => {
  const GB = 1024 ** 3;
  Object.assign(account, { cloudName: 'extra-app', plan: 'starter', planExpiresAt: new Date(Date.now() + DAY), extraBytes: 10 * GB });
  const usage = { bytes: 70 * GB, extraUsed: 0 };                          // Starter has 75 GB
  mock.method(Usage, 'findOne', () => ({ lean: async () => ({ ...usage }) }));
  mock.method(Usage, 'updateOne', async (_, change) => { for (const [k, v] of Object.entries(change.$inc)) usage[k] += v; return { modifiedCount: 1 }; });
  mock.method(Account, 'updateOne', async (_, change) => { account.extraBytes += change.$inc.extraBytes; });
  const stream = async (gb) => { countBytes('extra-app', gb * GB); await flushUsage(); forgetAnswer('extra-app'); return Math.round(account.extraBytes / GB); };
  assert.equal(await stream(4), 10);                                       // 74: still inside the plan
  assert.equal(await stream(5), 6);                                        // 79: four beyond it
  account.plan = 'free';                                                   // the plan ends: 59 GB are now beyond the limit
  assert.equal(await stream(1), 5);                                        // but only what was streamed now counts
  account.plan = 'starter';
  usage.bytes = 75 * 1.2 * GB + usage.extraUsed + account.extraBytes - 1;
  assert.equal(await mayStream('extra-app'), true);
  usage.bytes += 2;
  forgetAnswer('extra-app');
  assert.equal(await mayStream('extra-app'), false);
});
