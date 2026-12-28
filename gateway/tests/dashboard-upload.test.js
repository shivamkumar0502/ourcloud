// Needs no MongoDB, Redis or Kafka.   Run:  npm test
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import express from 'express';

process.env.MASTER_KEY = '0'.repeat(64);
process.env.JWT_SECRET = 'test-secret';
process.env.KAFKA_BROKER = 'localhost:1';

const { FilePart, Account, Video } = await import('../db.js');
const { createLoginToken } = await import('../session.js');
const { accountsRouter } = await import('../routes/accounts.js');
const { createCluster, NODES } = await import('../../shared/cluster.js');

const account = { cloudName: 'aman-app', tokenVersion: 0 };
const { token } = createLoginToken(account);
let server;
let base;
before(async () => {
  mock.method(Account, 'findOne', async () => account);
  mock.method(FilePart, 'aggregate', async () => []);
  mock.method(Video, 'aggregate', async () => []);
  server = express().use(accountsRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const start = (body, headers = { Authorization: `Bearer ${token}` }) => fetch(`${base}/videos`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('a logged-in person can start an upload, in their own cloud only', async () => {
  const create = mock.method(Video, 'create', async () => {});
  const res = await start({ totalSize: 25 * 1024 * 1024, title: ' Physics.mp4 ', cloudName: 'someone-else' });
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.totalChunks, 3);
  assert.ok(body.uploadToken);
  const saved = create.mock.calls[0].arguments[0];
  assert.equal(saved.cloudName, 'aman-app');
  assert.equal(saved.title, 'Physics.mp4');
  assert.notEqual(saved.uploadTokenHash, body.uploadToken);
});

test('bad upload requests are refused', async () => {
  const create = mock.method(Video, 'create', async () => {});
  assert.equal((await start({ totalSize: 10 }, {})).status, 401);
  for (const totalSize of [undefined, 0, -1, 1.5, '10']) assert.equal((await start({ totalSize })).status, 400);
  assert.equal((await start({ totalSize: 10, title: { $gt: '' } })).status, 400);
  assert.equal((await start({ totalSize: 10, visibility: 'secret' })).status, 400);
  assert.equal(create.mock.callCount(), 0);

  mock.method(Video, 'deleteOne', async () => {});
  assert.equal((await start({ totalSize: 3 * 1024 ** 3 })).status, 413);   // the free plan allows 1 GB
});

test('a paused upload does not leave the storage node waiting', async () => {
  const node = http.createServer((req) => req.resume()).listen(0);   // never answers, like a node waiting for bytes
  await new Promise((resolve) => node.once('listening', resolve));
  const real = NODES[0].url;
  NODES[0].url = `http://localhost:${node.address().port}`;
  const browser = new PassThrough();
  const [write] = createCluster({ internalToken: 'x' }).streamToNodes(['A1'], 'c/v/chunk_0', browser, 1000, 'sha');
  browser.write('only a few bytes');
  setTimeout(() => browser.destroy(), 50);
  await assert.rejects(write);
  NODES[0].url = real;
  node.closeAllConnections();
  node.close();
});
