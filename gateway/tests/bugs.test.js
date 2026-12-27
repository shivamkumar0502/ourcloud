// Needs no MongoDB, Redis or Kafka: the database calls are replaced by small fakes.
// Run:  npm test
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import kafkajs from 'kafkajs';

process.env.MASTER_KEY = '0'.repeat(64);
process.env.JWT_SECRET = 'test-secret';
process.env.KAFKA_BROKER = 'localhost:1';

// Fake Kafka: remember what was sent
const sent = [];
kafkajs.Kafka.prototype.producer = () => ({ send: async (job) => { sent.push(job); } });

const { Account, ApiKey, Video } = await import('../db.js');
const { hashPassword, encrypt } = await import('../crypto.js');
const { checkUploadSignature } = await import('../signature.js');
const { createSignature } = await import('../../sdk/index.js');
const { accountsRouter } = await import('../routes/accounts.js');
const { uploadsRouter } = await import('../routes/uploads.js');
const { startCleanupJob } = await import('../cleanup.js');

let server;
let base;
before(async () => {
  server = express().use(uploadsRouter).use(accountsRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('login refuses a MongoDB operator as email', async () => {
  const account = { cloudName: 'aman-app', tokenVersion: 0, passwordHash: hashPassword('password123') };
  const find = mock.method(Account, 'findOne', async () => account);

  const attack = await post('/accounts/login', { email: { $gt: '' }, password: 'password123' });
  assert.equal(attack.status, 400);
  assert.equal(find.mock.callCount(), 0, 'the object must never reach the database');

  const normal = await post('/accounts/login', { email: 'aman@example.com', password: 'password123' });
  assert.equal(normal.status, 200);
});

test('login and signup refuse a password that is not text', async () => {
  mock.method(Account, 'findOne', async () => ({ passwordHash: hashPassword('password123') }));
  const login = await post('/accounts/login', { email: 'aman@example.com', password: { a: 1 } });
  assert.equal(login.status, 400);
  const signup = await post('/accounts/signup', { email: 'a@b.c', password: { length: 9 }, cloudName: 'aman-app' });
  assert.equal(signup.status, 400);
});

test('COMPLETE on an UPLOADED video queues the job again', async () => {
  mock.method(Video, 'findOne', async () => ({
    cloudName: 'aman-app', publicId: 'vid_1', status: 'UPLOADED',
    uploadTokenHash: crypto.createHash('sha256').update('token').digest('hex'),
  }));
  sent.length = 0;
  const res = await fetch(`${base}/uploads/aman-app/vid_1/complete`, {
    method: 'POST', headers: { 'X-Upload-Token': 'token' },
  });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].topic, 'video.uploaded');
});

test('a signed upload updates "last used" of the key', async () => {
  mock.method(ApiKey, 'findOne', async () => ({
    _id: 'k1', status: 'active', role: 'upload', cloudName: 'aman-app', secretEncrypted: encrypt('sk_test'),
  }));
  const update = mock.method(ApiKey, 'updateOne', async () => {});
  const query = {
    cloud: 'aman-app', public_id: 'vid_1', api_key: 'ak_1', max_bytes: '10',
    expires: String(Math.floor(Date.now() / 1000) + 60),
  };

  const bad = await checkUploadSignature({ ...query, signature: 'wrong' });
  assert.equal(bad.status, 401);
  assert.equal(update.mock.callCount(), 0);

  const signature = createSignature({ action: 'upload', ...query }, 'sk_test');
  assert.deepEqual(await checkUploadSignature({ ...query, signature }), { ok: true });
  assert.ok(update.mock.calls[0].arguments[1].lastUsedAt instanceof Date);
});

test('a database error in the cleanup job does not crash the Gateway', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const find = t.mock.method(Video, 'find', () => { throw new Error('MongoDB is down'); });
  startCleanupJob();
  t.mock.timers.tick(60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));   // an unhandled rejection would fail this test
  assert.equal(find.mock.callCount(), 3);   // cleanup, requeue, unfinished deletes
});

test('a video stuck on UPLOADED is queued again', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(Video, 'find', async (query) => (query.status === 'UPLOADED' ? [{ _id: 1, cloudName: 'aman-app', publicId: 'vid_9' }] : []));
  const update = t.mock.method(Video, 'updateOne', async () => {});
  sent.length = 0;
  startCleanupJob();
  t.mock.timers.tick(60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].topic, 'video.uploaded');
  assert.equal(update.mock.callCount(), 1);
});
