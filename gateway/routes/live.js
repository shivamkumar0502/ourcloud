// The teacher's side of live classes: everything here needs a login.
import express from 'express';
import crypto from 'node:crypto';
import { Live, LiveMessage, LivePoll, LiveStudent, LiveVote } from '../db.js';
import { redis } from '../cluster.js';
import { decrypt, encrypt } from '../crypto.js';
import { requireLogin } from '../session.js';
import { hit, tooMany } from '../rateLimit.js';
import { planOf } from '../plans.js';
import { storageOf } from '../storage.js';
import { isId } from '../folders.js';
import { ownerPlayToken } from '../playToken.js';
import { queueEvent } from '../webhooks.js';
import { enter, tell } from '../rooms.js';
import { ingest } from '../liveServer.js';
import { requireVerified } from './accounts.js';
import { handsKey, roomState, showMessage, showPoll } from './room.js';

export const liveRouter = express.Router();

async function ownClass(req, res, next) {
  req.live = await Live.findOne({ cloudName: req.cloudName, publicId: req.params.id }).lean();
  return req.live ? next() : res.status(404).json({ error: 'Class not found' });
}
const limits = (account) => { const p = planOf(account); return { maxHours: p.liveHours, atOnce: p.liveAtOnce, maxStudents: p.liveStudents }; };

// ---------- The stream from the browser: small pieces, one after the other ----------
liveRouter.post('/live/:id/ingest/:take/:seq', express.raw({ type: () => true, limit: '16mb' }), requireLogin, async (req, res) => {
  const { id, take, seq } = req.params;
  if (!/^[\w-]{8,40}$/.test(take) || !/^\d{1,7}$/.test(seq) || !Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Wrong piece' });
  if (!await Live.exists({ cloudName: req.cloudName, publicId: id })) return res.status(404).json({ error: 'Class not found' });
  const answer = await ingest(id, take, seq, req.body).catch(() => null);
  if (!answer) return res.status(503).json({ error: 'The live server cannot be reached' });
  res.status(answer.status).json(await answer.json().catch(() => ({ error: 'The live server did not answer' })));
});

liveRouter.use('/live', express.json());

const show = (l, cloud) => ({
  id: l.publicId, title: l.title, visibility: l.visibility, startsAt: l.startsAt, status: l.status, startedAt: l.startedAt, endedAt: l.endedAt,
  recording: l.recording, chat: l.chat, peak: l.peak, maxHours: l.maxHours, maxStudents: l.maxStudents,
  ...(l.visibility === 'private' && { playToken: ownerPlayToken(cloud, l.publicId) }),
});

function fields(body, partial) {
  const out = {};
  if (body?.title !== undefined || !partial) {
    out.title = typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if (!out.title) return { error: 'Give the class a title' };
  }
  if (body?.visibility !== undefined) {
    if (!['public', 'private'].includes(body.visibility)) return { error: 'visibility must be public or private' };
    out.visibility = body.visibility;
  }
  if (body?.startsAt !== undefined) {
    const at = body.startsAt === null ? null : new Date(body.startsAt);
    if (at && (Number.isNaN(at.getTime()) || Math.abs(at - Date.now()) > 366 * 24 * 3600_000)) return { error: 'This is not a valid time' };
    out.startsAt = at;
  }
  if (body?.chat !== undefined) out.chat = Boolean(body.chat);
  return { out };
}

liveRouter.get('/live', requireLogin, async (req, res) => {
  const [rows, ready] = await Promise.all([Live.find({ cloudName: req.cloudName }).sort({ createdAt: -1 }).limit(200).lean(), redis.get('live-server').catch(() => null)]);
  res.json({ ready: Boolean(ready), classes: rows.map((l) => show(l, req.cloudName)) });
});

liveRouter.post('/live', requireLogin, requireVerified, async (req, res) => {
  const { out, error } = fields(req.body, false);
  if (error) return res.status(400).json({ error });
  const wait = await hit('live-new', req.cloudName, 60, 3600);
  if (wait) return tooMany(res, wait);
  const storage = await storageOf(req.cloudName);
  if (storage.used >= storage.limit) return res.status(403).json({ error: 'Your storage is full, so the recording would have no place. Delete some videos or choose a bigger plan' });
  const secret = crypto.randomBytes(16).toString('hex');
  const live = await Live.create({
    cloudName: req.cloudName, publicId: `live_${crypto.randomBytes(6).toString('hex')}`, ...out, ...limits(req.account),
    streamHash: crypto.createHash('sha256').update(secret).digest('hex'), streamEncrypted: encrypt(secret),
  });
  res.status(201).json(show(live, req.cloudName));
});

liveRouter.get('/live/:id', requireLogin, ownClass, async (req, res) => {
  // The plan may have changed since the class was planned
  if (req.live.status === 'SCHEDULED') { Object.assign(req.live, limits(req.account)); await Live.updateOne({ _id: req.live._id, status: 'SCHEDULED' }, limits(req.account)); }
  res.json({
    ...show(req.live, req.cloudName),
    obs: { server: process.env.OBS_URL || `rtmp://${req.hostname}:${process.env.RTMP_PORT || 1935}/live`, key: `${req.live.publicId}_${decrypt(req.live.streamEncrypted)}` },
  });
});

liveRouter.patch('/live/:id', requireLogin, ownClass, async (req, res) => {
  const { out, error } = fields(req.body, true);
  if (error) return res.status(400).json({ error });
  if (out.visibility && req.live.status === 'ENDED') return res.status(409).json({ error: 'Change this at the recording, on the Videos page' });
  const live = await Live.findOneAndUpdate({ _id: req.live._id }, out, { returnDocument: 'after' }).lean();
  await tell(live.publicId, { type: 'details', title: live.title, startsAt: live.startsAt, chat: live.chat });
  res.json(show(live, req.cloudName));
});

liveRouter.post('/live/:id/end', requireLogin, ownClass, async (req, res) => {
  const live = await Live.findOneAndUpdate({ _id: req.live._id, status: 'LIVE' }, { status: 'ENDED', endedAt: new Date(), recording: 'WAITING' });
  if (!live) return res.status(409).json({ error: 'This class is not running' });
  await tell(live.publicId, { type: 'status', status: 'ENDED' });
  queueEvent(req.cloudName, 'live.ended', { publicId: live.publicId, title: live.title });
  res.json({ status: 'ENDED' });
});

// The recording is a video of its own and stays
liveRouter.delete('/live/:id', requireLogin, ownClass, async (req, res) => {
  const { publicId, status, recording } = req.live;
  if (status === 'LIVE') return res.status(409).json({ error: 'End the class first' });
  if (recording === 'WAITING') return res.status(409).json({ error: 'The recording is being saved. Try again in a minute' });
  await Live.deleteOne({ _id: req.live._id });
  await Promise.all([LiveMessage, LivePoll, LiveVote, LiveStudent].map((m) => m.deleteMany({ publicId })));
  await redis.del(handsKey(publicId)).catch(() => {});
  res.json({ deleted: publicId });
});

// ---------- In the class ----------
liveRouter.get('/live/:id/events', requireLogin, ownClass, async (req, res) => {
  const [first, hands] = await Promise.all([roomState(req.live, true), redis.hGetAll(handsKey(req.live.publicId))]);
  if (res.destroyed) return;
  enter(req.live.publicId, res, { teacher: true }, {
    ...first, muted: req.live.muted, hands: Object.entries(hands).map(([student, text]) => ({ student, ...JSON.parse(text) })).sort((a, b) => a.at - b.at),
  });
});

liveRouter.post('/live/:id/messages', requireLogin, ownClass, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 1000) : '';
  if (!text) return res.status(400).json({ error: 'The message is empty' });
  if (req.live.status === 'ENDED') return res.status(409).json({ error: 'This class is over' });
  const message = await LiveMessage.create({ publicId: req.live.publicId, name: 'Teacher', text });
  await tell(req.live.publicId, { type: 'message', message: showMessage(message, false) });
  res.status(201).json({ id: String(message._id) });
});

liveRouter.delete('/live/:id/messages/:messageId', requireLogin, ownClass, async (req, res) => {
  if (isId(req.params.messageId)) await LiveMessage.deleteOne({ _id: req.params.messageId, publicId: req.live.publicId });
  await tell(req.live.publicId, { type: 'message-deleted', ids: [req.params.messageId] });
  res.json({ deleted: req.params.messageId });
});

// This student may watch, but not write any more. What he wrote disappears.
liveRouter.post('/live/:id/mute', requireLogin, ownClass, async (req, res) => {
  const { student, muted } = req.body ?? {};
  if (typeof student !== 'string' || !/^[vc]:/.test(student) || student.length > 200) return res.status(400).json({ error: 'student is missing' });
  const { publicId } = req.live;
  await Live.updateOne({ _id: req.live._id }, muted ? { $addToSet: { muted: student } } : { $pull: { muted: student } });
  if (muted) {
    const gone = await LiveMessage.find({ publicId, student }).select('_id').lean();
    await LiveMessage.deleteMany({ publicId, student });
    await redis.hDel(handsKey(publicId), student);
    await tell(publicId, { type: 'message-deleted', ids: gone.map((m) => String(m._id)) });
    await tell(publicId, { type: 'hand', teacher: true, student, up: false });
  }
  await tell(publicId, { type: 'muted', to: student, muted: Boolean(muted) });
  res.json({ student, muted: Boolean(muted) });
});

liveRouter.delete('/live/:id/hands/:student', requireLogin, ownClass, async (req, res) => {
  await redis.hDel(handsKey(req.live.publicId), req.params.student);
  await tell(req.live.publicId, { type: 'hand', teacher: true, student: req.params.student, up: false });
  res.json({ done: true });
});

liveRouter.post('/live/:id/polls', requireLogin, ownClass, async (req, res) => {
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const question = text(req.body?.question, 300);
  const options = Array.isArray(req.body?.options) ? req.body.options.map((o) => text(o, 100)) : [];
  const { correct } = req.body ?? {};
  if (!question || options.length < 2 || options.length > 6 || !options.every(Boolean)) return res.status(400).json({ error: 'A poll needs a question and 2 to 6 answers' });
  if (correct !== undefined && !(Number.isInteger(correct) && correct >= 0 && correct < options.length)) return res.status(400).json({ error: 'Choose which answer is right' });
  if (req.live.status !== 'LIVE') return res.status(409).json({ error: 'Start the class first' });
  const { publicId } = req.live;
  await LivePoll.updateMany({ publicId, open: true }, { open: false });
  const poll = await LivePoll.create({ publicId, question, options, correct });
  await tell(publicId, { type: 'poll', poll: await showPoll(poll, false), secret: { poll: await showPoll(poll, true) } });
  res.status(201).json({ id: String(poll._id) });
});

liveRouter.post('/live/:id/polls/:pollId/close', requireLogin, ownClass, async (req, res) => {
  const { publicId } = req.live;
  const poll = isId(req.params.pollId) && await LivePoll.findOneAndUpdate({ _id: req.params.pollId, publicId }, { open: false }, { returnDocument: 'after' }).lean();
  if (!poll) return res.status(404).json({ error: 'Poll not found' });
  await tell(publicId, { type: 'poll', poll: await showPoll(poll, false) });
  res.json({ closed: true });
});

liveRouter.get('/live/:id/report', requireLogin, ownClass, async (req, res) => {
  const { publicId } = req.live;
  const [students, polls] = await Promise.all([LiveStudent.find({ publicId }).sort({ seconds: -1 }).limit(5000).lean(), LivePoll.find({ publicId }).sort({ createdAt: 1 }).lean()]);
  res.json({
    students: students.map((s) => ({ name: s.name, viewer: s.viewer || undefined, seconds: s.seconds, firstAt: s.firstAt, lastAt: s.lastAt })),
    polls: await Promise.all(polls.map((p) => showPoll(p, true))),
  });
});
