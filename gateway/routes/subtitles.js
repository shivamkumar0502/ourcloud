import express from 'express';
import { Subtitle, Usage, Video } from '../db.js';
import { redis } from '../cluster.js';
import { publish } from '../kafka.js';
import { requireLogin } from '../session.js';
import { checkPlayToken } from '../playToken.js';
import { planOf } from '../plans.js';
import { LANGUAGES } from '../../shared/languages.js';
import { readSubtitles, writeVtt } from '../../shared/vtt.js';

export const subtitlesRouter = express.Router();
const month = () => new Date().toISOString().slice(0, 7);
const known = (lang) => Object.hasOwn(LANGUAGES, lang);

// ---------- For the player ----------
async function mayWatch(req, res, next) {
  const { cloud, publicId, token } = req.params;
  const video = await Video.findOne({ cloudName: cloud, publicId, status: 'READY' }).select('visibility').lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  if (video.visibility === 'private' && await checkPlayToken(token, cloud, publicId)) return res.status(403).json({ error: 'This video is private' });
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, max-age=60' });
  next();
}
const list = async (req, res) => {
  const rows = await Subtitle.find({ cloudName: req.params.cloud, publicId: req.params.publicId, status: 'READY' }).select('lang').lean();
  res.json(rows.map((s) => ({ lang: s.lang, label: LANGUAGES[s.lang] })));
};
const file = async (req, res) => {
  const row = await Subtitle.findOne({ cloudName: req.params.cloud, publicId: req.params.publicId, lang: req.params.lang, status: 'READY' }).lean();
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.type('text/vtt').send(row.vtt);
};
for (const base of ['/play/:cloud/:publicId', '/play/:cloud/:publicId/s/:token']) {
  subtitlesRouter.get(`${base}/subtitles.json`, mayWatch, list);
  subtitlesRouter.get(`${base}/subtitles/:lang.vtt`, mayWatch, file);
}

// ---------- For the dashboard ----------
const mine = (req) => ({ cloudName: req.cloudName, publicId: req.params.publicId });
async function ownVideo(req, res, next) {
  req.video = await Video.findOne({ ...mine(req), status: { $ne: 'DELETING' } }).lean();
  return req.video ? next() : res.status(404).json({ error: 'Video not found' });
}
const route = '/videos/:publicId/subtitles';

subtitlesRouter.get(route, requireLogin, ownVideo, async (req, res) => {
  const [rows, usage, ai] = await Promise.all([
    Subtitle.find(mine(req)).select('-vtt').sort({ lang: 1 }).lean(),
    Usage.findOne({ cloudName: req.cloudName, month: month() }).lean(),
    redis.get('worker:subtitles').catch(() => null),               // a worker with an AI key says so every 30 seconds
  ]);
  res.json({
    ai: Boolean(ai),
    minutesLeft: Math.max(0, planOf(req.account).subtitleMinutes - (usage?.subtitleMinutes ?? 0)),
    languages: LANGUAGES,
    subtitles: rows.map((s) => ({ lang: s.lang, label: LANGUAGES[s.lang], source: s.source, status: s.status, error: s.error })),
  });
});

// Let the AI write them: in the spoken language, and in English if wanted
subtitlesRouter.post(route, express.json(), requireLogin, ownVideo, async (req, res) => {
  const { spoken, english = false } = req.body ?? {};
  if (typeof spoken !== 'string' || !known(spoken)) return res.status(400).json({ error: 'Choose the language that is spoken in the video' });
  if (req.video.status !== 'READY') return res.status(409).json({ error: 'The video is not ready yet' });
  if (!req.video.source?.hasAudio) return res.status(400).json({ error: 'This video has no sound' });
  if (!await redis.get('worker:subtitles')) return res.status(503).json({ error: 'AI subtitles are not set up yet' });

  // Never write over a file somebody corrected by hand
  const own = await Subtitle.findOne({ ...mine(req), source: 'upload', lang: { $in: [spoken, ...(english ? ['en'] : [])] } }).select('lang').lean();
  if (own) return res.status(409).json({ error: `You uploaded ${LANGUAGES[own.lang]} subtitles yourself. Delete them first` });

  const working = await Subtitle.find({ ...mine(req), status: { $in: ['QUEUED', 'WORKING'] } }).select('lang').lean();
  const langs = [...new Set([spoken, ...(english ? ['en'] : [])])].filter((l) => !working.some((w) => w.lang === l));
  if (!langs.length) return res.status(409).json({ error: 'These subtitles are already being written' });

  // Take the minutes first, in one step, so two clicks cannot use the same minutes
  const each = Math.max(1, Math.ceil((req.video.source.duration ?? 0) / 60));
  const limit = planOf(req.account).subtitleMinutes;
  const where = { cloudName: req.cloudName, month: month() };
  await Usage.updateOne(where, { $setOnInsert: { bytes: 0 } }, { upsert: true });
  const taken = await Usage.updateOne(
    { ...where, $expr: { $lte: [{ $add: [{ $ifNull: ['$subtitleMinutes', 0] }, each * langs.length] }, limit] } },
    { $inc: { subtitleMinutes: each * langs.length } },
  );
  if (!taken.modifiedCount) return res.status(403).json({ error: `This needs ${each * langs.length} minutes of AI subtitles. Your plan has ${limit} a month` });

  for (const lang of langs) {
    const row = await Subtitle.findOneAndUpdate(
      { ...mine(req), lang },
      { $set: { source: 'ai', spoken, status: 'QUEUED', minutes: each, month: month() }, $unset: { error: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    // If this fails, the cleanup job queues it again
    await publish('video.subtitles', req.params.publicId, { id: String(row._id) }).catch((error) => console.log(`Subtitles not queued: ${error.message}`));
  }
  res.status(202).json({ queued: langs });
});

// Upload your own, or a corrected file (.vtt or .srt)
subtitlesRouter.put(`${route}/:lang`, express.text({ type: () => true, limit: '1mb' }), requireLogin, ownVideo, async (req, res) => {
  if (!known(req.params.lang)) return res.status(400).json({ error: 'Unknown language' });
  const cues = typeof req.body === 'string' ? readSubtitles(req.body) : [];
  if (!cues.length) return res.status(400).json({ error: 'No subtitles found in this file. Use a .vtt or .srt file' });
  await Subtitle.updateOne({ ...mine(req), lang: req.params.lang },
    { $set: { source: 'upload', status: 'READY', vtt: writeVtt(cues) }, $unset: { error: 1, spoken: 1, minutes: 1, month: 1 } }, { upsert: true });
  res.json({ lang: req.params.lang, lines: cues.length });
});

subtitlesRouter.get(`${route}/:lang`, requireLogin, ownVideo, async (req, res) => {
  const row = await Subtitle.findOne({ ...mine(req), lang: req.params.lang, status: 'READY' }).lean();
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json({ vtt: row.vtt });
});

subtitlesRouter.delete(`${route}/:lang`, requireLogin, ownVideo, async (req, res) => {
  const row = await Subtitle.findOneAndDelete({ ...mine(req), lang: req.params.lang });
  // Nobody has listened yet: the minutes go back
  if (row?.status === 'QUEUED') await Usage.updateOne({ cloudName: req.cloudName, month: row.month }, { $inc: { subtitleMinutes: -row.minutes } });
  res.json({ deleted: req.params.lang });
});
