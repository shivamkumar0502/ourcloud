// The students' side of a live class. The links are the same as for a video: /play/<cloud>/<class>/(s/<token>/)...
import express from 'express';
import { Live, LiveMessage, LivePoll, LiveVote, Video } from '../db.js';
import { redis } from '../cluster.js';
import { checkPlayToken } from '../playToken.js';
import { countBytes, mayStream } from '../usage.js';
import { hit, rateLimit, tooMany } from '../rateLimit.js';
import { isId } from '../folders.js';
import { enter, studentsIn, tell } from '../rooms.js';
import { liveFile, remember } from '../liveServer.js';

export const roomRouter = express.Router();
const LIVE_ID = /^live_[0-9a-f]{12}$/;
const AFTER_END_MS = 40_000;                // students are a few seconds behind the teacher

// ---------- May this person be here? ----------
async function findClass(req, res, next) {
  const { cloud, publicId, token } = req.params;
  if (!LIVE_ID.test(publicId) || (!token && req.path.startsWith('/s/'))) return next('router');   // /s/... was already checked above
  const live = await remember(`live|${publicId}`, 1500, () => Live.findOne({ publicId }).lean());
  if (live?.cloudName !== cloud) return next('router');         // deleted, but the recording may still be there
  // A token on a public class is checked too: it carries the name for the watermark
  if (live.visibility === 'private' || token) {
    const problem = await remember(`token|${publicId}|${token}`, 15_000, () => checkPlayToken(token, cloud, publicId));
    if (problem) return res.status(403).set('Cache-Control', 'no-store').json({ error: problem });
  }
  req.live = live;
  const name = token?.split('.')[3];
  req.viewer = name ? Buffer.from(name, 'base64url').toString() : '';
  next();
}

// ---------- The video of a RUNNING class ----------
async function playLive(req, res, next) {
  const { live } = req;
  const running = live.status === 'LIVE' || (live.status === 'ENDED' && Date.now() - live.endedAt.getTime() < AFTER_END_MS);
  if (!running) return next('router');      // the recording is an ordinary video
  const file = req.params.file.join('/');
  // A short class: the recording can be ready before the last students have seen the end
  if (live.status === 'ENDED' && !/\/t\d+_\d+\.ts$/.test(file)
    && await remember(`ready|${live.publicId}`, 2000, () => Video.exists({ cloudName: live.cloudName, publicId: live.publicId, status: 'READY' }))) return next('router');
  if (!/^(master\.m3u8|\d{3}p\/(index\.m3u8|t\d+_\d+\.ts))$/.test(file)) return res.status(404).json({ error: 'Not found' });
  res.set('Access-Control-Allow-Origin', '*');
  if (file === 'master.m3u8' && !await mayStream(live.cloudName)) return res.status(403).set('Cache-Control', 'no-store').json({ error: 'This account has used all of its streaming for this month' });
  const bytes = await liveFile(`${live.publicId}/${file}`).catch(() => undefined);
  if (!bytes) return res.status(bytes === null ? 404 : 503).set('Cache-Control', 'no-store').json({ error: 'Not found' });
  const segment = file.endsWith('.ts');
  res.set({
    'Content-Type': segment ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
    'Cache-Control': segment ? `${live.visibility === 'private' ? 'private' : 'public'}, max-age=3600, immutable` : 'no-cache',
  });
  countBytes(live.cloudName, bytes.length);
  res.end(bytes);
}

// ---------- What a student sees ----------
export const showPoll = async (poll, forTeacher) => {
  if (!poll) return null;
  const votes = poll.options.map(() => 0);
  if (forTeacher || !poll.open) {
    for (const v of await LiveVote.aggregate([{ $match: { pollId: poll._id } }, { $group: { _id: '$option', n: { $sum: 1 } } }])) votes[v._id] = v.n;
  }
  return {
    id: String(poll._id), question: poll.question, options: poll.options, open: poll.open,
    ...((forTeacher || !poll.open) && { votes, correct: poll.correct ?? undefined }),      // while it is open nobody can peek
  };
};
export const showMessage = (m, forTeacher) => ({
  id: String(m._id), name: m.name, text: m.text, at: m.createdAt, fromTeacher: !m.student, ...(forTeacher && m.student && { student: m.student, viewer: m.viewer }),
});
export async function roomState(live, forTeacher) {
  const [messages, poll, video, students] = await Promise.all([
    LiveMessage.find({ publicId: live.publicId }).sort({ createdAt: -1 }).limit(100).lean(),
    LivePoll.findOne({ publicId: live.publicId }).sort({ createdAt: -1 }).lean(),
    live.status === 'ENDED' ? Video.findOne({ cloudName: live.cloudName, publicId: live.publicId }).select('status').lean() : null,
    studentsIn(live.publicId),
  ]);
  return {
    title: live.title, status: live.status, startsAt: live.startsAt, startedAt: live.startedAt, chat: live.chat, students,
    recording: live.status !== 'ENDED' ? undefined
      : video?.status === 'READY' ? 'ready'
        : live.recording === 'NONE' || ['FAILED', 'DELETING'].includes(video?.status) || (live.recording === 'SAVED' && !video) ? 'none' : 'making',
    messages: messages.reverse().map((m) => showMessage(m, forTeacher)),
    // While nothing is running an old poll is of no use
    poll: live.status === 'LIVE' ? await showPoll(poll, forTeacher) : null,
  };
}
// The recording's length of life is short here, so many students can ask at once
const state = (live) => remember(`room|${live.publicId}|${live.status}`, 1000, () => roomState(live, false));

const info = async (req, res) => {
  const { messages, poll, ...rest } = await state(req.live);
  res.set('Cache-Control', 'no-store').json(rest);
};

// ---------- Who is this student? ----------
// With a signed link: the name in the link, which nobody can change. Without: a random number in the browser.
export const studentKey = (viewer, clientId) => (viewer ? `v:${viewer}` : `c:${clientId}`);
function student(req, res, next) {
  const { clientId, name } = req.body ?? {};
  if (typeof clientId !== 'string' || !/^[\w-]{16,64}$/.test(clientId)) return res.status(400).json({ error: 'clientId is missing' });
  req.student = studentKey(req.viewer, clientId);
  req.name = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!req.name) return res.status(400).json({ error: 'Please enter your name' });
  next();
}

const join = async (req, res) => {
  const { live } = req;
  if (live.status === 'ENDED') return res.status(409).json({ error: 'This class is over' });
  if (await studentsIn(live.publicId) >= live.maxStudents) return res.status(403).json({ error: 'This class is full' });
  const [first, vote] = await Promise.all([state(live), LiveVote.find({ publicId: live.publicId, student: req.student }).sort({ _id: -1 }).limit(1).lean()]);
  if (res.destroyed) return;
  enter(live.publicId, res, { student: req.student, name: req.name, viewer: req.viewer }, {
    ...first, muted: live.muted.includes(req.student), voted: first.poll && String(vote[0]?.pollId) === first.poll.id ? vote[0].option : undefined,
  });
};

const running = (req, res, next) => (req.live.status === 'ENDED' ? res.status(409).json({ error: 'This class is over' }) : next());

const write = async (req, res) => {
  const { live } = req;
  const text = typeof req.body.text === 'string' ? req.body.text.trim().slice(0, 300) : '';
  if (!text) return res.status(400).json({ error: 'The message is empty' });
  if (!live.chat) return res.status(403).json({ error: 'The teacher has closed the chat' });
  if (live.muted.includes(req.student)) return res.status(403).json({ error: 'You cannot write in this class any more' });
  const wait = await hit('live-chat', `${live.publicId}:${req.student}`, 5, 10);
  if (wait) return res.status(429).json({ error: 'You are writing too fast. Wait a few seconds' });
  const message = await LiveMessage.create({ publicId: live.publicId, student: req.student, name: req.name, viewer: req.viewer, text });
  await tell(live.publicId, { type: 'message', message: showMessage(message, false), secret: { message: showMessage(message, true) } });
  res.status(201).json({ id: String(message._id) });
};

const vote = async (req, res) => {
  const { pollId, option } = req.body;
  const poll = isId(pollId) && await LivePoll.findOne({ _id: pollId, publicId: req.live.publicId }).lean();
  if (!poll || !Number.isInteger(option) || option < 0 || option >= poll.options.length) return res.status(400).json({ error: 'Unknown answer' });
  if (!poll.open) return res.status(409).json({ error: 'This poll is closed' });
  try {
    await LiveVote.create({ pollId, publicId: req.live.publicId, student: req.student, option });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'You have already answered' });
    throw error;
  }
  await tellVotes(req.live.publicId, poll);
  res.status(201).json({ voted: option });
};
// The teacher sees the bars grow, but at most once a second
const waiting = new Set();
async function tellVotes(id, poll) {
  if (waiting.has(id)) return;
  waiting.add(id);
  setTimeout(async () => {
    waiting.delete(id);
    try { await tell(id, { type: 'poll', teacher: true, poll: await showPoll(await LivePoll.findById(poll._id).lean(), true) }); } catch { /* the next vote tells */ }
  }, 1000);
}

export const handsKey = (id) => `live-hands:${id}`;
const hand = async (req, res) => {
  const { live, student: who, name } = req;
  if (live.muted.includes(who)) return res.status(403).json({ error: 'You cannot do this any more' });
  if (await hit('live-hand', `${live.publicId}:${who}`, 10, 60)) return tooMany(res, 60);
  if (req.body.up) await redis.hSet(handsKey(live.publicId), who, JSON.stringify({ name, viewer: req.viewer, at: Date.now() }));
  else await redis.hDel(handsKey(live.publicId), who);
  await redis.expire(handsKey(live.publicId), 24 * 3600);
  await tell(live.publicId, { type: 'hand', teacher: true, student: who, name, viewer: req.viewer, up: Boolean(req.body.up) });
  res.json({ up: Boolean(req.body.up) });
};

const json = express.json({ limit: '10kb' });
for (const base of ['/play/:cloud/:publicId/s/:token', '/play/:cloud/:publicId']) {
  const router = express.Router({ mergeParams: true });
  router.use(findClass);
  router.get('/room', info);
  router.post('/room/join', rateLimit('live-join', { max: 3000, seconds: 600 }), json, student, join);     // a whole school can share one address
  router.post('/room/messages', json, student, running, write);
  router.post('/room/vote', json, student, running, vote);
  router.post('/room/hand', json, student, running, hand);
  router.get('/*file', playLive);
  roomRouter.use(base, router);
}
