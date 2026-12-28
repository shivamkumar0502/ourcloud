// Needs no MongoDB, Redis or Kafka.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.MASTER_KEY = '0'.repeat(64);
process.env.JWT_SECRET = 'test-secret';
process.env.KAFKA_BROKER = 'localhost:1';
process.env.UPLOADS_PER_HOUR = '3';

const { FilePart, Account, Subtitle, Video, VideoDay, Blob } = await import('../db.js');
const { cluster, redis } = await import('../cluster.js');
const { createLoginToken } = await import('../session.js');
const { hashPassword } = await import('../crypto.js');
const { clientIp } = await import('../rateLimit.js');
const { finishDelete } = await import('../deleteVideo.js');
const { accountsRouter } = await import('../routes/accounts.js');

const account = { cloudName: 'aman-app', tokenVersion: 0, passwordHash: hashPassword('password123') };
const Authorization = `Bearer ${createLoginToken(account).token}`;
const counts = new Map();
let server;
let base;
before(async () => {
  server = express().use(accountsRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  mock.restoreAll();
  counts.clear();
  mock.method(redis, 'incr', async (key) => { counts.set(key, (counts.get(key) ?? 0) + 1); return counts.get(key); });
  mock.method(redis, 'expire', async () => {});
  mock.method(redis, 'del', async (key) => counts.delete(key));
  mock.method(Account, 'findOne', async () => account);
});
const send = (method, path, body) => fetch(base + path, {
  method, headers: { 'Content-Type': 'application/json', Authorization }, body: body && JSON.stringify(body),
});
const login = (password) => send('POST', '/accounts/login', { email: 'aman@example.com', password });

test('the 11th wrong password is refused, with the time to wait', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong')).status, 401);
  const res = await login('password123');
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.match((await res.json()).error, /Try again in \d+ minute/);
});

test('a correct login resets the counter', async () => {
  for (let i = 0; i < 9; i++) await login('wrong');
  assert.equal((await login('password123')).status, 200);
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong')).status, 401);
});

test('people can still log in when Redis is down', async () => {
  mock.method(redis, 'incr', async () => { throw new Error('down'); });
  assert.equal((await login('password123')).status, 200);
});

test('uploads per hour are limited', async () => {
  mock.method(Video, 'create', async () => {});
  mock.method(FilePart, 'aggregate', async () => []);
  mock.method(Video, 'aggregate', async () => []);
  for (let i = 0; i < 3; i++) assert.equal((await send('POST', '/videos', { totalSize: 10 })).status, 201);
  assert.equal((await send('POST', '/videos', { totalSize: 10 })).status, 429);
});

test('IPv6 addresses of one home count together', () => {
  assert.equal(clientIp({ ip: '2001:db8:1:2:aaaa::1' }), clientIp({ ip: '2001:db8:1:2:bbbb:1:2:3' }));
  assert.notEqual(clientIp({ ip: '2001:db8:1:2::1' }), clientIp({ ip: '2001:db8:1:3::1' }));
  assert.equal(clientIp({ ip: '::ffff:10.0.0.1' }), '10.0.0.1');
});

test('delete only looks in your own cloud', async () => {
  const find = mock.method(Video, 'findOneAndUpdate', async () => null);
  assert.equal((await send('DELETE', '/videos/vid_other')).status, 404);
  assert.equal(find.mock.calls[0].arguments[0].cloudName, 'aman-app');
});

test('files on a node that is away are deleted later, and never forgotten', async () => {
  const blobs = [
    { _id: 1, key: 'c/v/thumb.jpg', scheme: 'replica', nodes: ['A1', 'B1', 'C1'] },
    { _id: 2, key: 'c/v/hls/360p/part_0', scheme: 'ec', pieces: [{ index: 0, node: 'A2' }, { index: 1, node: null }] },
  ];
  mock.method(Blob, 'updateMany', async () => {});
  mock.method(Blob, 'find', () => ({ lean: async () => [...blobs] }));
  mock.method(Blob, 'deleteOne', async ({ _id }) => { blobs.splice(blobs.findIndex((b) => b._id === _id), 1); });
  mock.method(Blob, 'deleteMany', async () => {});
  mock.method(VideoDay, 'deleteMany', async () => {});
  mock.method(Subtitle, 'deleteMany', async () => {});
  mock.method(Video, 'findById', () => ({ lean: async () => ({ deletedAt: new Date(Date.now() - 10 * 60 * 1000) }) }));
  const removeRecord = mock.method(Video, 'deleteOne', async () => {});
  const video = { _id: 9, cloudName: 'c', publicId: 'v' };

  const away = mock.method(cluster, 'remove', async (node) => node !== 'B1');
  await finishDelete(video);
  assert.deepEqual(away.mock.calls.map((c) => c.arguments.join(' ')).sort(),
    ['A1 c/v/thumb.jpg', 'A2 c/v/hls/360p/part_0/p0', 'B1 c/v/thumb.jpg', 'C1 c/v/thumb.jpg']);
  assert.deepEqual(blobs.map((b) => b._id), [1]);
  assert.equal(removeRecord.mock.callCount(), 0);

  mock.method(cluster, 'remove', async () => true);
  await finishDelete(video);
  assert.equal(blobs.length, 0);
  assert.equal(removeRecord.mock.callCount(), 1);
});
