// Needs no MongoDB, Redis or Kafka.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.MASTER_KEY = '0'.repeat(64);
process.env.JWT_SECRET = 'test-secret';
process.env.KAFKA_BROKER = 'localhost:1';

const { Account, ApiKey, Folder, Video, VideoDay } = await import('../db.js');
const { redis } = await import('../cluster.js');
const { encrypt } = await import('../crypto.js');
const { createLoginToken } = await import('../session.js');
const { checkPlayToken } = await import('../playToken.js');
const { createEmbedUrl, createPlayUrl } = await import('../../sdk/index.js');
const { libraryRouter } = await import('../routes/library.js');
const { statsRouter } = await import('../routes/stats.js');

const account = { cloudName: 'aman-app', tokenVersion: 0 };
const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${createLoginToken(account).token}` };
const FOLDER = 'a'.repeat(24);
const lean = (value) => ({ lean: async () => value, select: () => ({ lean: async () => value }) });
const VIEW = 'view-1234567890-abcdef';
let server;
let base;
let video;
let bits;
let added;
before(async () => {
  server = express().use(statsRouter).use(libraryRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  mock.restoreAll();
  video = { visibility: 'public' };
  bits = new Set();
  added = [];
  mock.method(Account, 'findOne', async () => account);
  mock.method(ApiKey, 'findOne', () => lean({ status: 'active', role: 'read', cloudName: 'aman-app', secretEncrypted: encrypt('sk') }));
  mock.method(Video, 'findOne', () => lean(video));
  mock.method(redis, 'incr', async () => 1);
  mock.method(redis, 'expire', async () => {});
  mock.method(redis, 'setBit', async (key, bit) => { const id = `${key}:${bit}`; const old = Number(bits.has(id)); bits.add(id); return old; });
  mock.method(VideoDay, 'updateOne', async (where, change) => { added.push({ where, ...change.$inc }); });
});
const call = (method, path, body) => fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
const report = (body, path = '/play/aman-app/vid_1/events') => call('POST', path, { view: VIEW, seconds: 5, parts: [], ...body });
const signed = { cloudName: 'aman-app', apiKey: 'ak_1', apiSecret: 'sk', publicId: 'vid_1' };

// ---------- Watermark ----------
test('the watermark is signed: removing or changing it breaks the link', async () => {
  const token = createEmbedUrl({ appUrl: 'https://x', ...signed, viewer: 'राहुल 98765' }).split('#')[1];
  assert.equal(await checkPlayToken(token, 'aman-app', 'vid_1'), '');
  const [expires, key, signature, name] = token.split('.');
  assert.equal(Buffer.from(name, 'base64url').toString(), 'राहुल 98765');
  assert.notEqual(await checkPlayToken([expires, key, signature].join('.'), 'aman-app', 'vid_1'), '');
  assert.notEqual(await checkPlayToken([expires, key, signature, Buffer.from('Someone').toString('base64url')].join('.'), 'aman-app', 'vid_1'), '');
  assert.notEqual(await checkPlayToken(`${token}.x`, 'aman-app', 'vid_1'), '');
  const plain = createPlayUrl({ gatewayUrl: 'https://x', ...signed }).split('/s/')[1].split('/')[0];
  assert.equal(await checkPlayToken(plain, 'aman-app', 'vid_1'), '');       // links without a name still work
});

// ---------- Statistics ----------
test('one visit is one view, and each part counts once', async () => {
  assert.equal((await report({ parts: [0, 1, 1] })).status, 204);
  await report({ parts: [1, 2] });
  assert.equal(added[0].views, 1);
  assert.deepEqual([added[0]['parts.0'], added[0]['parts.1']], [1, 1]);
  assert.equal(added[1].views, undefined);
  assert.equal(added[1]['parts.1'], undefined);
  assert.equal(added[1]['parts.2'], 1);
  assert.deepEqual(Object.keys(added[0].where).sort(), ['cloudName', 'day', 'publicId']);   // nothing about the viewer
});

test('strange reports are refused', async () => {
  for (const bad of [{ view: 'x' }, { view: 'a.b/c'.repeat(5) }, { seconds: 1e9 }, { seconds: -1 }, { seconds: '5' }, { parts: [20] }, { parts: [0.5] }, { parts: { $gt: 0 } }]) {
    assert.equal((await report(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(added.length, 0);
});

test('a private video accepts reports only with its link', async () => {
  video.visibility = 'private';
  assert.equal((await report({})).status, 403);
  const token = createEmbedUrl({ appUrl: 'https://x', ...signed, viewer: 'Rahul' }).split('#')[1];
  assert.equal((await report({}, `/play/aman-app/vid_1/s/${token}/events`)).status, 204);
});

// ---------- Folders and search ----------
test('search text is plain text, and pages continue where the last one ended', async () => {
  let filter;
  const rows = Array.from({ length: 49 }, (_, i) => ({ _id: String(i).padStart(24, '0'), publicId: `v${i}` }));
  mock.method(Video, 'find', (f) => { filter = f; return { sort: () => ({ limit: () => lean(rows) }) }; });
  const page = await (await call('GET', `/videos?folder=${FOLDER}&search=${encodeURIComponent('c++ (.*)')}`)).json();
  assert.equal(filter.cloudName, 'aman-app');
  assert.equal(filter.folderId, FOLDER);
  assert.equal(filter.$or[0].title.$regex, 'c\\+\\+ \\(\\.\\*\\)');
  assert.equal(page.videos.length, 48);
  assert.equal(page.next, rows[47]._id);
  assert.equal((await call('GET', '/videos?folder[$ne]=x')).status, 200);       // not parsed as an object
  assert.equal((await call('GET', '/videos?folder=abc')).status, 400);
});

test('videos cannot be moved into a folder of somebody else', async () => {
  const find = mock.method(Folder, 'findOne', () => lean(null));
  const update = mock.method(Video, 'findOneAndUpdate', () => lean({ publicId: 'vid_1' }));
  assert.equal((await call('PATCH', '/videos/vid_1', { folderId: FOLDER })).status, 404);
  assert.equal(find.mock.calls[0].arguments[0].cloudName, 'aman-app');
  assert.equal((await call('PATCH', '/videos/vid_1', { folderId: { $ne: 1 } })).status, 404);
  assert.equal((await call('PATCH', '/videos/vid_1', { title: '  ' })).status, 400);
  assert.equal((await call('PATCH', '/videos/vid_1', {})).status, 400);
  assert.equal(update.mock.callCount(), 0);
  assert.equal((await call('PATCH', '/videos/vid_1', { title: ' Motion ', folderId: null })).status, 200);
  assert.deepEqual(update.mock.calls[0].arguments[1], { $set: { title: 'Motion' }, $unset: { folderId: 1 } });
});

test('deleting a folder keeps its videos', async () => {
  mock.method(Folder, 'findOne', () => lean({ _id: FOLDER }));
  const move = mock.method(Video, 'updateMany', async () => {});
  mock.method(Folder, 'deleteOne', async () => {});
  assert.equal((await call('DELETE', `/folders/${FOLDER}`)).status, 200);
  assert.deepEqual(move.mock.calls[0].arguments, [{ cloudName: 'aman-app', folderId: FOLDER }, { $unset: { folderId: 1 } }]);
});
