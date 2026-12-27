import express from 'express';
import crypto from 'node:crypto';
import { Webhook, WebhookDelivery } from '../db.js';
import { encrypt } from '../crypto.js';
import { requireAdmin } from '../session.js';
import { rateLimit } from '../rateLimit.js';
import { isId } from '../folders.js';
import { urlProblem } from '../webhooks.js';
import { EVENTS } from '../../shared/events.js';

export const webhooksRouter = express.Router();
webhooksRouter.use('/webhooks', express.json(), requireAdmin);

const find = (req) => (isId(req.params.id) ? Webhook.findOne({ _id: req.params.id, cloudName: req.cloudName }).lean() : null);
const missing = (res) => res.status(404).json({ error: 'Webhook not found' });

webhooksRouter.get('/webhooks', async (req, res) => {
  const hooks = await Webhook.find({ cloudName: req.cloudName }).sort({ createdAt: 1 }).lean();
  res.json({ events: EVENTS, webhooks: hooks.map((h) => ({ id: String(h._id), url: h.url, events: h.events })) });
});

webhooksRouter.post('/webhooks', async (req, res) => {
  const { url, events } = req.body ?? {};
  const problem = typeof url === 'string' && url.length <= 500 ? urlProblem(url) : 'The address is missing';
  if (problem) return res.status(400).json({ error: problem });
  if (!Array.isArray(events) || !events.length || !events.every((e) => EVENTS.includes(e))) return res.status(400).json({ error: 'Choose at least one event' });
  if (await Webhook.countDocuments({ cloudName: req.cloudName }) >= 5) return res.status(400).json({ error: 'At most 5 webhooks' });
  const secret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  const hook = await Webhook.create({ cloudName: req.cloudName, url, events: [...new Set(events)], secretEncrypted: encrypt(secret) });
  res.status(201).json({ id: String(hook._id), url, events: hook.events, secret });          // shown only now
});

webhooksRouter.delete('/webhooks/:id', async (req, res) => {
  if (!await find(req)) return missing(res);
  await Webhook.deleteOne({ _id: req.params.id, cloudName: req.cloudName });
  await WebhookDelivery.deleteMany({ webhookId: req.params.id });
  res.json({ deleted: req.params.id });
});

webhooksRouter.post('/webhooks/:id/test', rateLimit('hook-test', { max: 20, seconds: 600, by: (req) => req.cloudName }), async (req, res) => {
  const hook = await find(req);
  if (!hook) return missing(res);
  await WebhookDelivery.create({ webhookId: hook._id, cloudName: req.cloudName, event: 'test', data: { message: 'Hello from ourcloud' } });
  res.status(202).json({ message: 'On its way' });
});

webhooksRouter.get('/webhooks/:id/deliveries', async (req, res) => {
  if (!await find(req)) return missing(res);
  const rows = await WebhookDelivery.find({ webhookId: req.params.id }).sort({ createdAt: -1 }).limit(20).lean();
  res.json(rows.map((d) => ({
    id: String(d._id), event: d.event, video: d.data?.title || d.data?.publicId, status: d.status, attempts: d.attempts, answer: d.answer, createdAt: d.createdAt,
    nextAt: d.status === 'waiting' && d.attempts > 0 ? d.nextAt : undefined,
  })));
});
