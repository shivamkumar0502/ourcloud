import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Webhook, WebhookDelivery } from './db.js';
import { decrypt } from './crypto.js';
import { createEvents } from '../shared/events.js';
import { signWebhook } from '../sdk/index.js';

export const queueEvent = createEvents({ Webhook, WebhookDelivery });

// ---------- Where may we send to? ----------
// The customer chooses the address, and WE open it, from inside our network. So never to our own machines.
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(ip, bits, 'ipv4');
// IPv6: only the public range 2000::/3 is allowed, without the tunnels into IPv4
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2002::', 16], ['2001::', 32], ['2001:db8::', 32]]) blocked.addSubnet(ip, bits, 'ipv6');
const localAllowed = () => process.env.WEBHOOK_ALLOW_LOCAL === '1';     // for development only

export function isPublicIp(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  return net.isIPv6(ip) && publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

export function urlProblem(text) {
  let url;
  try { url = new URL(text); } catch { return 'This is not a valid address'; }
  if (localAllowed() && url.protocol === 'http:') return '';
  if (url.protocol !== 'https:') return 'The address must start with https://';
  if (url.username || url.password) return 'The address must not contain a password';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? !isPublicIp(host) : !host.includes('.')) return 'This address is not reachable from the internet';
  return '';
}

// Checks the address at the moment of connecting, so a name that changes its IP afterwards cannot trick us
function safeLookup(host, options, callback) {
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return callback(error);
    if (!localAllowed() && !found.every((a) => isPublicIp(a.address))) return callback(new Error('not a public address'));
    if (options.all) return callback(null, found);
    callback(null, found[0].address, found[0].family);
  });
}

function post(address, body, headers) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST', lookup: safeLookup, headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, signal: AbortSignal.timeout(10_000),
    }, (response) => { response.destroy(); resolve(response.statusCode); });         // redirects are not followed
    request.on('error', (error) => reject(error.name === 'TimeoutError' || error.name === 'AbortError' ? new Error('no answer in 10 seconds') : error));
    request.end(body);
  });
}

// ---------- Sending ----------
const MINUTE = 60_000;
export const WAITS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 12 * 60 * MINUTE];   // then we give up

export async function deliver(delivery) {
  const hook = await Webhook.findOne({ _id: delivery.webhookId }).lean();
  if (!hook) return WebhookDelivery.deleteOne({ _id: delivery._id });
  const body = JSON.stringify({ id: String(delivery._id), event: delivery.event, createdAt: delivery.createdAt, data: delivery.data });
  let answer;
  let ok = false;
  try {
    const problem = urlProblem(hook.url);
    if (problem) throw new Error(problem);
    const status = await post(hook.url, body, {
      'Content-Type': 'application/json',
      'User-Agent': 'ourcloud-webhook',
      'X-Ourcloud-Signature': signWebhook(body, decrypt(hook.secretEncrypted)),
    });
    ok = status >= 200 && status < 300;
    answer = String(status);
  } catch (error) {
    answer = error.message.slice(0, 200);
  }
  const wait = WAITS[delivery.attempts - 1];
  return WebhookDelivery.updateOne({ _id: delivery._id }, ok ? { status: 'sent', answer }
    : wait ? { answer, nextAt: new Date(Date.now() + wait) } : { status: 'failed', answer });
}

// Takes one that is due. nextAt moves first, so two Gateways never send the same one, and a crash only delays it.
const take = () => WebhookDelivery.findOneAndUpdate(
  { status: 'waiting', nextAt: { $lte: new Date() } },
  { $inc: { attempts: 1 }, $set: { nextAt: new Date(Date.now() + 2 * MINUTE) } },
  { sort: { nextAt: 1 }, returnDocument: 'after' },
).lean();

export function startWebhookJob() {
  let busy = false;
  const work = async () => {
    if (busy) return;
    busy = true;
    try {
      const worker = async () => { for (let d = await take(); d; d = await take()) await deliver(d); };
      await Promise.all(Array.from({ length: 5 }, worker));     // one slow customer must not hold up the others
    } finally { busy = false; }
  };
  setInterval(() => work().catch((error) => console.log(`Webhooks failed: ${error.message}`)), 2000);
}
