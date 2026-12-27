import crypto from 'node:crypto';
import { safeEqual } from './crypto.js';

const id = () => process.env.RAZORPAY_KEY_ID;
const secret = () => process.env.RAZORPAY_KEY_SECRET;
const API = process.env.RAZORPAY_API_URL || 'https://api.razorpay.com/v1';

export const paymentsEnabled = () => Boolean(id() && secret());

async function call(method, path, body) {
  const response = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${id()}:${secret()}`).toString('base64')}`,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Razorpay ${method} ${path}: ${response.status} ${result.error?.description ?? ''}`);
  return result;
}

const hmac = (text, key) => crypto.createHmac('sha256', key).update(text).digest('hex');

export const createOrder = (order) => call('POST', '/orders', order);

// The browser says "paid". The signature proves that Razorpay said it.
export const checkoutSignatureOk = (orderId, paymentId, signature) =>
  safeEqual(signature, hmac(`${orderId}|${paymentId}`, secret()));

export const webhookSignatureOk = (rawBody, signature) =>
  Boolean(process.env.RAZORPAY_WEBHOOK_SECRET) && safeEqual(signature, hmac(rawBody, process.env.RAZORPAY_WEBHOOK_SECRET));

// Only "captured" money is really ours. Captures it if Razorpay is not set to do that by itself.
export async function capturedPayment(paymentId) {
  const path = `/payments/${encodeURIComponent(paymentId)}`;
  const payment = await call('GET', path);
  if (payment.status !== 'authorized') return payment;
  return call('POST', `${path}/capture`, { amount: payment.amount, currency: payment.currency })
    .catch(() => call('GET', path));                          // captured by Razorpay in the same moment
}
