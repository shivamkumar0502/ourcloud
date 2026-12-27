// Needs no MongoDB, Redis or storage nodes: they are replaced by small fakes.
// Run:  npm test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Blob } from '../db.js';
import { cluster, redis } from '../cluster.js';
import { checkBlob } from '../repair.js';
import { startMonitor } from '../monitor.js';
import { startScrubber } from '../scrubber.js';
import { NODES } from '../../shared/cluster.js';

const bytes = Buffer.from('#EXTM3U');
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
const log = () => {};

function fakeBlob(nodes) {
  const blob = { _id: 1, key: 'aman-app/vid_1/hls/master.m3u8', scheme: 'replica', sha256, nodes };
  mock.method(Blob, 'findOne', async () => blob);
  mock.method(Blob, 'updateOne', async (_, change) => Object.assign(blob, change));
  return blob;
}

test('locations survive when every node looks down for a moment (Redis restart)', async () => {
  const blob = fakeBlob(['A1', 'B1', 'C1']);
  mock.method(cluster, 'aliveNodes', async () => []);
  await checkBlob(blob.key, log);
  assert.deepEqual(blob.nodes, ['A1', 'B1', 'C1']);
});

test('a lost copy is still rebuilt in the same zone', async () => {
  const blob = fakeBlob(['A1', 'B1', 'C1']);
  mock.method(cluster, 'aliveNodes', async () => NODES.filter((n) => n.id !== 'C1').map((n) => ({ ...n, usedBytes: 0 })));
  mock.method(cluster, 'getBuffer', async () => bytes);
  const put = mock.method(cluster, 'put', async () => {});
  await checkBlob(blob.key, log);
  assert.equal(put.mock.callCount(), 1);
  assert.equal(blob.nodes.length, 3);
  assert.match(blob.nodes[2], /^C[23]$/);
});

test('database and Redis errors do not crash the monitor or the scrubber', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const down = () => { throw new Error('down'); };
  t.mock.method(redis, 'mGet', async () => down());
  t.mock.method(redis, 'sMembers', async () => down());
  t.mock.method(Blob, 'findOne', () => down());
  const messages = [];
  const options = { requestCheck: async () => {}, log: (m) => messages.push(m) };
  startMonitor(options);
  startScrubber(options);
  t.mock.timers.tick(60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));   // an unhandled rejection would fail this test
  for (const name of ['monitor', 'safety scan', 'scrubber']) {
    assert.ok(messages.some((m) => m.startsWith(`${name} failed`)), `${name} should log its error`);
  }
});
