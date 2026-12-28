// Needs no MongoDB, Redis or Kafka.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

process.env.MASTER_KEY = '0'.repeat(64);
process.env.JWT_SECRET = 'test-secret';
process.env.KAFKA_BROKER = 'localhost:1';
delete process.env.SMTP_URL;

const { FilePart, Account, ApiKey, EmailToken, Usage, Video, Blob } = await import('../db.js');
const { cluster, redis } = await import('../cluster.js');
const { createLoginToken } = await import('../session.js');
const { encrypt, verifyPassword } = await import('../crypto.js');
const { ownerPlayToken } = await import('../playToken.js');
const { createPlayUrl, createUploadUrl } = await import('../../sdk/index.js');
const { checkUploadSignature } = await import('../signature.js');
const { accountsRouter } = await import('../routes/accounts.js');
const { emailRouter } = await import('../routes/email.js');
const { playRouter } = await import('../routes/play.js');

const GB = 1024 ** 3;
const playlist = Buffer.from('#EXTM3U');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const account = { _id: 'a1', cloudName: 'aman-app', email: 'aman@example.com', tokenVersion: 0 };
const Authorization = `Bearer ${createLoginToken(account).token}`;
let key;
let server;
let base;
const lean = (value) => ({ lean: async () => value, select: () => ({ lean: async () => value }), then: (ok) => ok(value) });

before(async () => {
  server = express().use(playRouter).use(accountsRouter).use(emailRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  mock.restoreAll();
  delete process.env.SMTP_URL;
  key = { status: 'active', role: 'read', cloudName: 'aman-app', secretEncrypted: encrypt('sk_test') };
  mock.method(redis, 'incr', async () => 1);
  mock.method(redis, 'expire', async () => {});
  mock.method(Account, 'findOne', async () => account);
  mock.method(ApiKey, 'findOne', () => lean(key));
  mock.method(ApiKey, 'updateOne', async () => {});
  mock.method(Video, 'findOne', () => lean({ visibility: 'private' }));
  mock.method(Blob, 'findOne', () => lean({ key: 'k', sha256: sha256(playlist), nodes: ['A1'] }));
  mock.method(Usage, 'findOne', () => lean(null));
  mock.method(cluster, 'aliveNodes', async () => [{ id: 'A1' }]);
  mock.method(cluster, 'getBuffer', async () => playlist);
});
const link = (change = {}) => createPlayUrl({ gatewayUrl: base, cloudName: 'aman-app', apiKey: 'ak_1', apiSecret: 'sk_test', publicId: 'vid_1', ...change });
const send = (method, path, body) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization }, body: JSON.stringify(body) });

// ---------- Private videos ----------
test('a private video plays only with a signed link', async () => {
  assert.equal((await fetch(`${base}/play/aman-app/vid_1/master.m3u8`)).status, 403);
  const res = await fetch(link());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /^private/);
  assert.equal((await fetch(`${base}/play/aman-app/vid_1/s/${ownerPlayToken('aman-app', 'vid_1')}/master.m3u8`)).status, 200);
});

test('a link is useless for another video, after its time, or when changed', async () => {
  assert.equal((await fetch(link().replace('/vid_1/', '/vid_2/'))).status, 403);
  assert.equal((await fetch(link({ apiSecret: 'sk_wrong' }))).status, 403);
  const expired = await fetch(link({ expiresInSeconds: -5 }));
  assert.equal(expired.status, 403);
  assert.match((await expired.json()).error, /expired/);
  assert.equal((await fetch(link().replace(/s\/(\d+)\./, (_, t) => `s/${Number(t) + 9999}.`))).status, 403);
  assert.equal((await fetch(link({ apiKey: 'owner' }))).status, 403);
});

test('revoked keys, upload keys and keys of others cannot sign play links', async () => {
  for (const change of [{ status: 'revoked' }, { role: 'upload' }, { cloudName: 'someone-else' }]) {
    Object.assign(key, { status: 'active', role: 'read', cloudName: 'aman-app' }, change);
    assert.equal((await fetch(link())).status, 403, JSON.stringify(change));
  }
});

test('public videos, also old ones without the field, need no link', async () => {
  for (const video of [{ visibility: 'public' }, {}]) {
    mock.method(Video, 'findOne', () => lean(video));
    const res = await fetch(`${base}/play/aman-app/vid_1/master.m3u8`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /^public/);
  }
});

test('"private" in an upload link cannot be removed by the browser', async () => {
  key.role = 'upload';
  mock.method(ApiKey, 'findOne', async () => key);
  const url = new URL(createUploadUrl({ gatewayUrl: base, cloudName: 'aman-app', apiKey: 'ak_1', apiSecret: 'sk_test', publicId: 'vid_1', maxBytes: 10, visibility: 'private' }));
  const query = Object.fromEntries(url.searchParams);
  assert.deepEqual(await checkUploadSignature(query), { ok: true });
  const { visibility: _, ...without } = query;
  assert.equal((await checkUploadSignature(without)).status, 401);
  assert.equal((await checkUploadSignature({ ...query, visibility: 'public' })).status, 401);
});

// ---------- Storage ----------
test('an upload that does not fit is refused and leaves no record', async () => {
  mock.method(Video, 'create', async () => {});
  const remove = mock.method(Video, 'deleteOne', async () => {});
  mock.method(FilePart, 'aggregate', async () => []);
  mock.method(Video, 'aggregate', async () => [{ bytes: 5.2 * GB }]);
  const res = await send('POST', '/videos', { totalSize: 0.5 * GB });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /4\.7 of 5 GB is used/);
  assert.equal(remove.mock.callCount(), 1);

  mock.method(Account, 'findOne', async () => ({ ...account, storageLimitGb: 50 }));   // a bigger plan
  assert.equal((await send('POST', '/videos', { totalSize: 0.5 * GB })).status, 201);
});

// ---------- Email ----------
test('forgot password answers the same for unknown emails, and stores only a hash', async () => {
  const lines = [];
  mock.method(console, 'log', (line) => lines.push(line));
  const create = mock.method(EmailToken, 'create', async () => {});
  const known = await send('POST', '/accounts/forgot-password', { email: 'aman@example.com' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  mock.method(Account, 'findOne', async () => null);
  const unknown = await send('POST', '/accounts/forgot-password', { email: 'nobody@example.com' });
  assert.equal(known.status, unknown.status);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(create.mock.callCount(), 1);
  const token = lines.join('\n').match(/reset-password#(\S+)/)[1];
  assert.equal(create.mock.calls[0].arguments[0].hash, sha256(token));
});

test('a reset link works once and logs out every device', async () => {
  let left = { accountId: 'a1' };
  mock.method(EmailToken, 'findOneAndDelete', async () => { const found = left; left = null; return found; });
  mock.method(EmailToken, 'deleteMany', async () => {});
  const update = mock.method(Account, 'updateOne', async () => {});
  assert.equal((await send('POST', '/accounts/reset-password', { token: 't', password: 'short' })).status, 400);
  assert.equal((await send('POST', '/accounts/reset-password', { token: { $ne: 1 }, password: 'new-password' })).status, 400);
  assert.equal((await send('POST', '/accounts/reset-password', { token: 't', password: 'new-password' })).status, 200);
  assert.equal((await send('POST', '/accounts/reset-password', { token: 't', password: 'new-password' })).status, 400);
  assert.equal(update.mock.callCount(), 1);
  const change = update.mock.calls[0].arguments[1];
  assert.equal(change.$inc.tokenVersion, 1);
  assert.ok(verifyPassword('new-password', change.$set.passwordHash));
});

test('with SMTP set, unconfirmed accounts cannot upload or create keys', async () => {
  process.env.SMTP_URL = 'smtp://localhost:1';
  assert.equal((await send('POST', '/videos', { totalSize: 10 })).status, 403);
  assert.equal((await send('POST', '/keys', { role: 'read' })).status, 403);
});
