// Live classes: takes the teacher's stream (from the browser or from OBS), makes HLS out of it,
// and turns the class into a normal video when it is over. Only the Gateway talks to this service, plus OBS on port 1935.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Kafka } from 'kafkajs';
import NodeMediaServer from 'node-media-server';
import logger from 'node-media-server/src/core/logger.js';
import { connectDb, Live, Webhook, WebhookDelivery } from './db.js';
import { redis } from './cluster.js';
import { createEvents } from '../shared/events.js';
import { livePlaylist, masterPlaylist, QUALITIES, segmentsOf } from './media.js';
import { joinTakes, saveRecording } from './recording.js';
import { Takes } from './takes.js';

const PORT = Number(process.env.LIVE_PORT || 4000);
const RTMP_PORT = Number(process.env.RTMP_PORT || 1935);
const WORK_DIR = path.resolve(process.env.LIVE_DIR || './work');
const MAX_CLASSES = Number(process.env.LIVE_MAX || Math.max(1, Math.floor(os.availableParallelism() / 2)));   // each needs 1 to 2 CPU cores
const SILENT_MS = 10_000;                  // no data: "the connection is interrupted"
const GONE_MS = Number(process.env.LIVE_GONE_MINUTES || 15) * 60_000;   // the teacher never came back: end the class
const MAX_PIECE = 16 * 1024 * 1024;
const log = (text) => console.log(`[live] ${text}`);

await connectDb();
await redis.connect();
const producer = new Kafka({ clientId: 'live-server', brokers: [process.env.KAFKA_BROKER] }).producer();
await producer.connect();
const publish = (topic, key, value) => producer.send({ topic, messages: [{ key, value: JSON.stringify(value) }] });
const requestCheck = (key) => publish('blob.check', key, { key }).catch(() => {});
const queueEvent = createEvents({ Webhook, WebhookDelivery });
const tell = (id, event) => redis.publish(`live:${id}`, JSON.stringify(event)).catch(() => {});
const takes = new Takes({ workDir: WORK_DIR, log });

// ---------- May this class start now? ----------
async function refusal(live) {
  if (!live || !['SCHEDULED', 'LIVE'].includes(live.status)) return 'This class is over';
  if (takes.running.has(live.publicId)) return '';
  if (live.status === 'SCHEDULED') {
    const others = await Live.countDocuments({ cloudName: live.cloudName, status: 'LIVE' });
    if (others >= live.atOnce) return `Your plan allows ${live.atOnce} live ${live.atOnce === 1 ? 'class' : 'classes'} at the same time`;
  }
  if (takes.running.size >= MAX_CLASSES) return 'The live server is full at the moment. Please try again in a few minutes';
  return '';
}

// ---------- For the Gateway ----------
const answer = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_PIECE) throw new Error('too big');
    parts.push(part);
  }
  return Buffer.concat(parts);
}
const expected = Buffer.from(process.env.INTERNAL_TOKEN || '');
function trusted(req) {
  const got = Buffer.from(String(req.headers['x-internal-token'] ?? ''));
  return expected.length > 0 && got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

const starting = new Set();
async function handle(req, res) {
  if (!trusted(req)) return answer(res, 401, { error: 'no' });
  let m = /^\/ingest\/(live_[0-9a-f]{12})\/([\w-]{8,40})\/(\d{1,7})$/.exec(req.url);
  if (m && req.method === 'POST') {
    const [, id, token] = m;
    const seq = Number(m[3]);
    const bytes = await readBody(req);
    if (seq === 0 && takes.running.get(id)?.token !== token) {
      if (starting.has(id)) return answer(res, 409, { error: 'restart' });
      starting.add(id);
      try {
        const problem = await refusal(await Live.findOne({ publicId: id }).lean());
        if (problem) return answer(res, 403, { error: problem });
        await takes.start(id, { token, source: 'browser' });
      } finally { starting.delete(id); }
    }
    return (await takes.write(id, token, seq, bytes)) === 'ok' ? answer(res, 200, { next: seq + 1 }) : answer(res, 409, { error: 'restart' });
  }

  m = /^\/hls\/(live_[0-9a-f]{12})\/(?:(\d{3}p)\/)?(master\.m3u8|index\.m3u8|t\d+_\d+\.ts)$/.exec(req.url);
  if (!m || req.method !== 'GET') return answer(res, 404, { error: 'Not found' });
  const [, id, quality, file] = m;
  const dir = takes.dir(id);
  if (file === 'master.m3u8') return res.end(masterPlaylist());
  if (!QUALITIES.some((q) => q.name === quality)) return answer(res, 404, { error: 'Not found' });
  if (file === 'index.m3u8') {
    const segments = await segmentsOf(dir, quality);
    return segments.length ? res.end(livePlaylist(segments)) : answer(res, 404, { error: 'Not started' });
  }
  const bytes = await fs.readFile(path.join(dir, quality, file)).catch(() => null);
  return bytes ? res.end(bytes) : answer(res, 404, { error: 'Not found' });
}
http.createServer((req, res) => {
  handle(req, res).catch((error) => { log(error.message); if (!res.headersSent) answer(res, 500, { error: 'Something went wrong' }); });
}).listen(PORT, process.env.LIVE_BIND || '127.0.0.1');

// ---------- For OBS: rtmp://<server>:1935/live, stream key = <class>_<secret> ----------
const isLocal = (session) => /^(::ffff:)?127\.0\.0\.1:|^::1:/.test(session.ip);
const rtmp = new NodeMediaServer({
  bind: process.env.RTMP_BIND || '0.0.0.0', rtmp: { port: RTMP_PORT }, record: { auto: false }, store: { path: path.join(WORK_DIR, '.rtmp') },
});
logger.level = 'error';
rtmp.on('prePlay', (session) => { if (!isLocal(session)) session.close(); });       // only our own ffmpeg may watch
rtmp.on('prePublish', async (session) => {
  const [, id, secret] = /^\/live\/(live_[0-9a-f]{12})_([0-9a-f]{32})$/.exec(session.streamPath) ?? [];
  try {
    const live = id && await Live.findOne({ publicId: id }).lean();
    if (!live || crypto.createHash('sha256').update(secret).digest('hex') !== live.streamHash) return session.close();
    const problem = await refusal(live);
    if (problem) { tell(id, { type: 'refused', text: problem, teacher: true }); return session.close(); }
    const take = await takes.start(id, { source: 'obs', input: ['-rw_timeout', '15000000', '-i', `rtmp://127.0.0.1:${RTMP_PORT}${session.streamPath}`] });
    const end = () => { if (takes.running.get(id) === take) takes.stop(id); };
    if (session.socket.destroyed) end(); else session.socket.once('close', end);
    take.close = () => session.close();
    const alive = setInterval(() => { if (takes.running.get(id) !== take) return clearInterval(alive); if (session.inBytes !== take.bytes) { take.bytes = session.inBytes; take.at = Date.now(); } }, 2000);
  } catch (error) { log(`OBS: ${error.message}`); session.close(); }
});
await fs.mkdir(WORK_DIR, { recursive: true });
for (const id of await fs.readdir(WORK_DIR)) {      // left over from before a restart
  if (id.startsWith('live_') && !await Live.exists({ publicId: id, $or: [{ status: { $ne: 'ENDED' } }, { recording: 'WAITING' }] })) await fs.rm(path.join(WORK_DIR, id), { recursive: true, force: true });
}
await rtmp.run();

// ---------- Every second: what has changed? ----------
const quiet = new Map();                   // class → since when no data comes (told to the students)
async function watch(live) {
  const id = live.publicId;
  const take = takes.running.get(id);

  if (live.status === 'SCHEDULED') {
    if (!take) return;
    const ready = await Promise.all(QUALITIES.map((q) => segmentsOf(takes.dir(id), q.name)));
    if (ready.some((s) => s.length < 2)) return;
    const changed = await Live.findOneAndUpdate({ _id: live._id, status: 'SCHEDULED' }, { status: 'LIVE', startedAt: new Date() });
    if (!changed) return;
    log(`${id}: LIVE`);
    await tell(id, { type: 'status', status: 'LIVE' });
    return queueEvent(live.cloudName, 'live.started', { publicId: id, title: live.title });
  }

  // LIVE: does the teacher still send?
  const silent = !take || Date.now() - take.at > SILENT_MS;
  if (silent && !quiet.has(id)) { quiet.set(id, Date.now()); await tell(id, { type: 'signal', ok: false }); }
  if (!silent && quiet.delete(id)) await tell(id, { type: 'signal', ok: true });
  const tooLong = Date.now() - live.startedAt.getTime() > live.maxHours * 3600_000;
  if (tooLong || Date.now() - (quiet.get(id) ?? Date.now()) > GONE_MS) {
    log(`${id}: ended by us, ${tooLong ? 'the time of the plan is over' : 'no signal'}`);
    const ended = await Live.findOneAndUpdate({ _id: live._id, status: 'LIVE' }, { status: 'ENDED', endedAt: new Date(), recording: 'WAITING' });
    if (ended) { await tell(id, { type: 'status', status: 'ENDED' }); await queueEvent(live.cloudName, 'live.ended', { publicId: id, title: live.title }); }
  }
}

// The class is over: stop ffmpeg, keep the recording
const saving = new Set();
async function finish(live) {
  const id = live.publicId;
  if (saving.has(id)) return;
  saving.add(id);
  try {
    takes.running.get(id)?.close?.();
    await takes.stop(id);
    quiet.delete(id);
    const file = await joinTakes(takes.dir(id));
    if (file) await saveRecording(live, file, publish, requestCheck);
    await Live.updateOne({ _id: live._id }, { recording: file ? 'SAVED' : 'NONE' });
    await tell(id, { type: 'recording' });
    log(`${id}: ${file ? 'recording saved' : 'nothing to record'}`);
    setTimeout(() => fs.rm(takes.dir(id), { recursive: true, force: true }).catch(() => {}), 60_000);   // students are a few seconds behind
    saving.delete(id);
  } catch (error) {
    log(`${id}: recording failed, trying again in 30 seconds: ${error.message}`);
    setTimeout(() => saving.delete(id), 30_000);
  }
}

let busy = false;
async function round() {
  if (busy) return;
  busy = true;
  try {
    const active = await Live.find({ $or: [{ publicId: { $in: [...takes.running.keys()] } }, { status: 'LIVE' }, { recording: 'WAITING' }] }).lean();
    for (const live of active) {
      if (live.status === 'ENDED') void finish(live); else await watch(live);
    }
    // Deleted while it was running
    for (const id of takes.running.keys()) if (!active.some((l) => l.publicId === id) && !starting.has(id) && !await Live.exists({ publicId: id })) { takes.running.get(id)?.close?.(); await takes.stop(id); await fs.rm(takes.dir(id), { recursive: true, force: true }); }
    await redis.set('live-server', '1', { EX: 15 });          // the dashboard asks for this
  } finally { busy = false; }
}
setInterval(() => round().catch((error) => log(error.message)), 1000);

async function stop() {
  setTimeout(() => process.exit(0), 6000);
  await takes.stopAll();                    // the segments stay on the disk: after a restart the class goes on
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
log(`ready for ${MAX_CLASSES} ${MAX_CLASSES === 1 ? 'class' : 'classes'} at the same time, OBS on port ${RTMP_PORT}`);
