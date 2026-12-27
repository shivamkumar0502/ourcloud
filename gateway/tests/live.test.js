// Needs no MongoDB, Redis or live server.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import kafkajs from 'kafkajs';

Object.assign(process.env, { MASTER_KEY: '0'.repeat(64), JWT_SECRET: 'test-secret', KAFKA_BROKER: 'localhost:1', INTERNAL_TOKEN: 'inside', LIVE_SERVER_URL: 'http://live.test' });
kafkajs.Kafka.prototype.producer = () => ({ send: async () => {} });
const { Account, ApiKey, Live, LiveMessage, LivePoll, LiveStudent, LiveVote, Video } = await import('../db.js');
const { redis } = await import('../cluster.js');
const { createLoginToken } = await import('../session.js');
const { ownerPlayToken } = await import('../playToken.js');
const { attendanceOf, deliver } = await import('../rooms.js');
const { forgetRoom, liveFile } = await import('../liveServer.js');
const { liveRouter } = await import('../routes/live.js');
const { roomRouter, studentKey } = await import('../routes/room.js');

const ID = 'live_0123456789ab';
const POLL = 'c'.repeat(24);
const account = { _id: 'a1', cloudName: 'aman-app', email: 'aman@example.com', tokenVersion: 0 };
const q = (value) => { const it = { lean: async () => value, then: (ok, no) => Promise.resolve(value).then(ok, no) }; it.select = it.sort = it.limit = () => it; return it; };
const clientId = 'client-0123456789';
let live;
let sent;
let server;
let base;
const realFetch = globalThis.fetch;
before(async () => {
  server = express().use(liveRouter).use(roomRouter).use((req, res) => res.status(404).json({ error: 'recording' })).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  mock.restoreAll();
  forgetRoom(ID);
  live = { _id: 'l1', cloudName: 'aman-app', publicId: ID, title: 'Physics', visibility: 'public', status: 'LIVE', startedAt: new Date(), chat: true, muted: [], maxStudents: 2, atOnce: 1, maxHours: 1 };
  sent = [];
  mock.method(redis, 'publish', async (channel, text) => { sent.push(JSON.parse(text)); });
  mock.method(redis, 'incr', async () => 1);
  mock.method(redis, 'expire', async () => {});
  mock.method(redis, 'hGetAll', async () => ({}));
  mock.method(Account, 'findOne', async () => account);
  mock.method(ApiKey, 'findOne', () => q(null));
  mock.method(Live, 'findOne', (f) => q((f.publicId ?? ID) === ID && (f.cloudName ?? 'aman-app') === live.cloudName ? live : null));
  mock.method(LiveMessage, 'find', () => q([]));
  mock.method(LiveMessage, 'create', async (m) => ({ ...m, _id: 'm1', createdAt: new Date() }));
  mock.method(LivePoll, 'findOne', () => q({ _id: POLL, question: 'F = ?', options: ['ma', 'mv'], correct: 0, open: true }));
  mock.method(LiveVote, 'find', () => q([]));
  mock.method(LiveVote, 'aggregate', async () => [{ _id: 1, n: 3 }]);
  mock.method(LiveStudent, 'bulkWrite', async () => {});
});
const room = (path, body, link = '') => realFetch(`${base}/play/aman-app/${ID}${link}/room/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, name: 'Ravi', ...body }) });
const teacher = (method, path, body) => realFetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${createLoginToken(account).token}` }, body: body && JSON.stringify(body) });
const firstEvent = async (res) => { const { value } = await res.body.getReader().read(); return JSON.parse(Buffer.from(value).toString().slice(6)); };

test('a private class needs a valid link: for the video, the room and the chat', async () => {
  live.visibility = 'private';
  for (const link of ['', '/s/1.key.sig']) {
    assert.equal((await realFetch(`${base}/play/aman-app/${ID}${link}/master.m3u8`)).status, 403);
    assert.equal((await room('join', {}, link)).status, 403);
    assert.equal((await room('messages', { text: 'hi' }, link)).status, 403);
  }
  assert.equal((await room('messages', { text: 'hi' }, `/s/${ownerPlayToken('aman-app', ID)}`)).status, 201);
});

test('the class of another cloud does not exist', async () => {
  assert.equal((await realFetch(`${base}/play/other/${ID}/room`)).status, 404);
  live.cloudName = 'other';
  assert.equal((await teacher('POST', `/live/${ID}/end`)).status, 404);
});

test('after the class the same link leads to the recording, private too', async () => {
  Object.assign(live, { visibility: 'private', status: 'ENDED', endedAt: new Date(Date.now() - 60_000) });
  const res = await realFetch(`${base}/play/aman-app/${ID}/s/${ownerPlayToken('aman-app', ID)}/master.m3u8`);
  assert.equal((await res.json()).error, 'recording');                      // handed on to the video player route
});

test('a recording that is ready early replaces the live files at once', async () => {
  Object.assign(live, { status: 'ENDED', endedAt: new Date() });
  mock.method(Video, 'exists', async () => ({ _id: 'v1' }));
  assert.equal((await (await realFetch(`${base}/play/aman-app/${ID}/master.m3u8`)).json()).error, 'recording');
});

test('students never see the votes, the right answer or the phone number of others', async () => {
  const hello = await firstEvent(await room('join', {}));
  assert.deepEqual(hello.poll, { id: POLL, question: 'F = ?', options: ['ma', 'mv'], open: true });
  await room('messages', { text: 'hello' });
  const message = sent.find((e) => e.type === 'message');
  assert.equal(message.message.student, undefined);
  assert.equal(message.secret.message.student, studentKey('', clientId));
});

test('events reach the right people', async () => {
  live.maxStudents = 10;
  const listen = async (id) => (await room('join', { clientId: id })).body.getReader();
  const [one, two] = [await listen('client-1111111111'), await listen('client-2222222222')];
  const next = async (r) => Buffer.from((await r.read()).value).toString();
  await next(one); await next(two);
  deliver(ID, { type: 'hand', teacher: true });                             // students must not get this one
  deliver(ID, { type: 'muted', to: 'c:client-1111111111', muted: true });   // and only the first gets this
  deliver(ID, { type: 'end' });
  let first = await next(one);
  if (!first.includes('end')) first += await next(one);
  assert.match(first, /muted/);
  assert.doesNotMatch(first, /hand/);
  assert.equal(await next(two), 'data: {"type":"end"}\n\n');
  await Promise.all([one.cancel(), two.cancel()]);
});

test('chat: closed, muted, and over', async () => {
  live.chat = false;
  assert.equal((await room('messages', { text: 'a' })).status, 403);
  Object.assign(live, { chat: true, muted: [studentKey('', clientId)] });
  forgetRoom(ID);
  assert.equal((await room('messages', { text: 'a' })).status, 403);
  Object.assign(live, { muted: [], status: 'ENDED', endedAt: new Date() });
  forgetRoom(ID);
  assert.equal((await room('messages', { text: 'a' })).status, 409);
  assert.equal((await room('join', {})).status, 409);
});

test('one vote per student, only for answers that exist', async () => {
  let votes = 0;
  mock.method(LiveVote, 'create', async () => { if (votes++) throw Object.assign(new Error('twice'), { code: 11000 }); });
  assert.equal((await room('vote', { pollId: POLL, option: 5 })).status, 400);
  assert.equal((await room('vote', { pollId: { $ne: null }, option: 0 })).status, 400);
  assert.equal((await room('vote', { pollId: POLL, option: 1 })).status, 201);
  assert.equal((await room('vote', { pollId: POLL, option: 0 })).status, 409);
});

test('a full class takes nobody else', async () => {
  mock.method(redis, 'hGetAll', async () => ({ 'another-gateway': `2:${Date.now()}` }));
  assert.equal((await room('join', { clientId: 'client-9999999999' })).status, 403);
});

test('many students, one request to the live server; a failure is not remembered', async () => {
  let calls = 0;
  let status = 200;
  mock.method(globalThis, 'fetch', async (url, options) => { calls++; assert.equal(options.headers['x-internal-token'], 'inside'); return new Response('data', { status }); });
  const all = await Promise.all(Array.from({ length: 50 }, () => liveFile(`${ID}/720p/t1_0.ts`)));
  assert.equal(calls, 1);
  assert.equal(all[49].toString(), 'data');
  status = 500;
  await assert.rejects(liveFile(`${ID}/720p/t1_1.ts`));
  status = 200;
  assert.equal((await liveFile(`${ID}/720p/t1_1.ts`)).toString(), 'data');
});

test('attendance counts from the beginning of the class, not from the waiting room', () => {
  const person = { student: 'c:1', name: 'Ravi', since: 1000 };
  assert.equal(attendanceOf(ID, person, 61_000, 91_000).updateOne.update.$inc.seconds, 30);
  assert.equal(attendanceOf(ID, person, 61_000, 121_000).updateOne.update.$inc.seconds, 30);   // never twice
});

test('polls need a question, answers and a running class', async () => {
  assert.equal((await teacher('POST', `/live/${ID}/polls`, { question: 'x', options: ['a'] })).status, 400);
  assert.equal((await teacher('POST', `/live/${ID}/polls`, { question: 'x', options: ['a', 'b'], correct: 2 })).status, 400);
  live.status = 'SCHEDULED';
  assert.equal((await teacher('POST', `/live/${ID}/polls`, { question: 'x', options: ['a', 'b'] })).status, 409);
});

test('a running class cannot be deleted', async () => {
  assert.equal((await teacher('DELETE', `/live/${ID}`)).status, 409);
  assert.equal((await realFetch(`${base}/live/${ID}`)).status, 401);
});
