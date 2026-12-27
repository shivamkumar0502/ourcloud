// Everybody who is in a live class right now. One open HTTP answer per person, events go down it as they happen.
// Several Gateways: every event goes through Redis, and each Gateway passes it on to its own people.
import crypto from 'node:crypto';
import { redis } from './cluster.js';
import { Live, LiveStudent } from './db.js';
import { forgetRoom } from './liveServer.js';

const ME = crypto.randomUUID();
const rooms = new Map();                    // class → Set of { send, teacher, student, name, viewer, since }
let subscriber;

export async function connectRooms() {
  subscriber = redis.duplicate();
  subscriber.on('error', (error) => console.log(`Redis error (live rooms): ${error.message}`));
  await subscriber.connect();
  await subscriber.pSubscribe('live:live_*', (text, channel) => {
    try { deliver(channel.slice(5), JSON.parse(text)); } catch (error) { console.log(`Live event dropped: ${error.message}`); }
  });
  setInterval(() => count().catch((error) => console.log(`Live count failed: ${error.message}`)), 5000);
  setInterval(() => saveAttendance().catch((error) => console.log(`Attendance failed: ${error.message}`)), 30_000);
}

// teacher: true → only for the teacher. to: student → only for this student. secret: {...} → these fields only for the teacher.
export const tell = (id, event) => redis.publish(`live:${id}`, JSON.stringify(event));

export function deliver(id, { teacher, to, secret, ...event }) {
  forgetRoom(id);                           // whoever joins now must see this too
  const room = rooms.get(id);
  if (!room) return;
  const forStudents = `data: ${JSON.stringify(event)}\n\n`;
  const forTeacher = secret ? `data: ${JSON.stringify({ ...event, ...secret })}\n\n` : forStudents;
  for (const person of room) {
    if (to) { if (person.student === to) person.send(forStudents); continue; }
    if (person.teacher) person.send(forTeacher);
    else if (!teacher) person.send(forStudents);
  }
}

export function enter(id, res, person, first) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const here = {
    ...person,
    since: Date.now(),
    send: (text) => {
      // Somebody with a dead connection must not fill our memory. His player connects again.
      if (res.writableLength > 512 * 1024) return res.destroy();
      res.write(text);
    },
  };
  if (!rooms.has(id)) rooms.set(id, new Set());
  rooms.get(id).add(here);
  here.send(`data: ${JSON.stringify({ type: 'hello', ...first })}\n\n`);
  const beat = setInterval(() => here.send(':\n\n'), 20_000);       // keeps proxies from closing a silent connection
  res.once('close', () => {
    clearInterval(beat);
    rooms.get(id)?.delete(here);
    if (!rooms.get(id)?.size) rooms.delete(id);
    if (!here.teacher) saveOne(id, here).catch(() => {});
  });
}

// ---------- How many students, over all Gateways ----------
const studentsHere = (room) => new Set([...room].filter((p) => !p.teacher).map((p) => p.student)).size;
export async function studentsIn(id) {
  const all = await redis.hGetAll(`live-count:${id}`);
  return Object.entries(all).reduce((sum, [who, text]) => {
    const [n, at] = text.split(':').map(Number);
    return who !== ME && Date.now() - at < 15_000 ? sum + n : sum;
  }, rooms.has(id) ? studentsHere(rooms.get(id)) : 0);
}
async function count() {
  for (const [id, room] of rooms) {
    await redis.hSet(`live-count:${id}`, ME, `${studentsHere(room)}:${Date.now()}`);
    await redis.expire(`live-count:${id}`, 3600);
    const n = await studentsIn(id);
    deliver(id, { type: 'students', n });                           // locally: every Gateway does this for its own people
    if (n) await Live.updateOne({ publicId: id, status: 'LIVE' }, { $max: { peak: n } });
  }
}

// ---------- Attendance: only while the class is running ----------
const live = new Map();
async function isRunning(id) {
  const known = live.get(id);
  if (known && known.until > Date.now()) return known.startedAt;
  const startedAt = (await Live.findOne({ publicId: id, status: 'LIVE' }).select('startedAt').lean())?.startedAt?.getTime() ?? 0;
  if (live.size > 5000) live.clear();
  live.set(id, { startedAt, until: Date.now() + 5000 });
  return startedAt;
}
export function attendanceOf(id, person, startedAt, now = Date.now()) {
  const from = Math.max(person.since, startedAt);
  person.since = now;
  const seconds = Math.max(0, Math.round((now - from) / 1000));
  return { updateOne: {
    filter: { publicId: id, student: person.student },
    update: { $inc: { seconds }, $set: { name: person.name, viewer: person.viewer, lastAt: new Date(now) }, $setOnInsert: { firstAt: new Date(from) } },
    upsert: true,
  } };
}
async function saveOne(id, person) {
  const startedAt = await isRunning(id);
  if (startedAt) await LiveStudent.bulkWrite([attendanceOf(id, person, startedAt)]);
}
async function saveAttendance() {
  for (const [id, room] of rooms) {
    const startedAt = await isRunning(id);
    // The same student in two tabs counts once
    const students = [...new Map([...room].filter((p) => !p.teacher).map((p) => [p.student, p])).values()];
    if (startedAt && students.length) await LiveStudent.bulkWrite(students.map((p) => attendanceOf(id, p, startedAt)), { ordered: false });
    if (startedAt) for (const p of room) p.since = Date.now();
  }
}
