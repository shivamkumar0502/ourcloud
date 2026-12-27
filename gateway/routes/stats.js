import express from 'express';
import { Video, VideoDay } from '../db.js';
import { redis } from '../cluster.js';
import { requireLogin } from '../session.js';
import { checkPlayToken } from '../playToken.js';
import { clientIp, hit, rateLimit } from '../rateLimit.js';

export const statsRouter = express.Router();

export const PARTS = 20;                    // the video is divided into twentieths
const DAY = 24 * 3600 * 1000;
const dayOf = (date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });   // 2026-12-27

// ---------- The embed player reports what was watched ----------
// Body: { view: random id of this visit, seconds: watched since the last report, parts: twentieths reached for the first time }
// We store totals only. No name, no address, no watermark text.
const report = [express.json({ limit: '2kb' }), rateLimit('stats-ip', { max: 3000, seconds: 600 }), async (req, res) => {
  const { cloud, publicId, token } = req.params;
  const { view, seconds, parts } = req.body ?? {};
  if (typeof view !== 'string' || !/^[\w-]{16,40}$/.test(view)
    || typeof seconds !== 'number' || !(seconds >= 0 && seconds <= 60)
    || !Array.isArray(parts) || parts.length > PARTS || !parts.every((p) => Number.isInteger(p) && p >= 0 && p < PARTS)) {
    return res.status(400).json({ error: 'Invalid report' });
  }
  const video = await Video.findOne({ cloudName: cloud, publicId, status: 'READY' }).select('visibility').lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  if (video.visibility === 'private' && await checkPlayToken(token, cloud, publicId)) return res.status(403).json({ error: 'This video is private' });

  const visit = `${cloud}/${publicId}/${view}`;
  if (await hit('stats-view', visit, 12, 60)) return res.status(429).json({ error: 'Too many reports' });

  // The first report of a visit is a view, and each twentieth counts once per visit, even if a report is sent twice
  const fresh = await Promise.all([...new Set(parts)].map((p) => redis.setBit(`seen:${visit}`, p + 1, 1).then((old) => (old ? null : p))));
  const known = await redis.setBit(`seen:${visit}`, 0, 1);
  redis.expire(`seen:${visit}`, 24 * 3600).catch(() => {});

  const add = { seconds: Math.round(seconds) };
  if (!known) add.views = 1;
  for (const p of fresh) if (p !== null) add[`parts.${p}`] = 1;
  const where = { cloudName: cloud, publicId, day: dayOf(new Date()) };
  await VideoDay.updateOne(where, { $inc: add }, { upsert: true })
    .catch(() => VideoDay.updateOne(where, { $inc: add }));       // two first views of the day at the same moment
  res.status(204).end();
}];
statsRouter.post('/play/:cloud/:publicId/events', report);
statsRouter.post('/play/:cloud/:publicId/s/:token/events', report);

// ---------- For the dashboard ----------
statsRouter.get('/videos/:publicId/stats', requireLogin, async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const names = Array.from({ length: days }, (_, i) => dayOf(new Date(Date.now() - (days - 1 - i) * DAY)));
  const rows = await VideoDay.find({ cloudName: req.cloudName, publicId: req.params.publicId, day: { $gte: names[0] } }).lean();
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const sum = (get) => rows.reduce((total, r) => total + (get(r) ?? 0), 0);
  res.json({
    views: sum((r) => r.views),
    seconds: sum((r) => r.seconds),
    days: names.map((day) => ({ day, views: byDay.get(day)?.views ?? 0 })),
    parts: Array.from({ length: PARTS }, (_, p) => sum((r) => r.parts?.[p])),
  });
});
