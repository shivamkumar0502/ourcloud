// A small fake of R2 that checks signatures and fingerprints like the real one.   Run:  npm test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';

process.env.MASTER_KEY = '0'.repeat(64);
const { readSignature } = await import('../s3/sigv4.js');
const { checkR2, createR2, r2Settings } = await import('../../shared/r2.js');
const { createCluster, waitForQuorum } = await import('../../shared/cluster.js');
const { copiesNeeded, pickEcNodes, pickReplicaNodes } = await import('../../shared/placement.js');
const { createReader } = await import('../../shared/read.js');

const sha = (d) => crypto.createHash('sha256').update(d).digest('hex');
const files = new Map();
let fail = 0;                                            // the next n requests get "busy"
let server;
let bucket;
before(async () => {
  server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const p of req) parts.push(p);
    const body = Buffer.concat(parts);
    const say = (status, code) => { res.statusCode = status; res.end(code && `<Error><Code>${code}</Code></Error>`); };
    if (fail > 0) { fail--; return say(503, 'SlowDown'); }
    try { readSignature(req, { pathname: req.url, searchParams: new URLSearchParams() }).check('right'); } catch (error) { return say(403, error.code); }
    const [, name, ...rest] = decodeURIComponent(req.url).split('/');
    const key = rest.join('/');
    if (name !== 'videos') return say(404, 'NoSuchBucket');
    if (req.method === 'PUT') {
      if (sha(body) !== req.headers['x-amz-content-sha256']) return say(400, 'XAmzContentSHA256Mismatch');
      files.set(key, body);
      return say(200);
    }
    if (req.method === 'DELETE') { files.delete(key); return say(204); }
    if (!files.has(key)) return say(404, 'NoSuchKey');
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    res.statusCode = m ? 206 : 200;
    res.end(m ? files.get(key).subarray(Number(m[1]), Number(m[2]) + 1) : files.get(key));
  }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  bucket = { base: `http://localhost:${server.address().port}`, name: 'videos', accessKey: 'id', secret: 'right', region: 'auto' };
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { files.clear(); fail = 0; });
const redis = { mGet: async (keys) => keys.map(() => null), sMembers: async () => [] };           // no node is running

test('store, read a range, delete; and a short outage is not noticed', async () => {
  const r2 = createR2(bucket);
  fail = 2;
  await r2.put('aman-app/vid_1/hls/720p/part_0', Buffer.from('0123456789'), 10, sha('0123456789'));
  assert.equal((await r2.getBuffer('aman-app/vid_1/hls/720p/part_0', [2, 4])).toString(), '234');
  assert.equal(await r2.remove('aman-app/vid_1/hls/720p/part_0'), true);
  assert.equal(await r2.remove('aman-app/vid_1/hls/720p/part_0'), true);                         // already gone is fine
  await assert.rejects(r2.getBuffer('aman-app/vid_1/hls/720p/part_0'), /404/);
});

test('a chunk is streamed through, and damaged bytes are the uploader\'s 400', async () => {
  const cluster = createCluster({ redis, settings: { mode: 'r2', bucket } });
  const data = crypto.randomBytes(3_000_000);
  const targets = pickReplicaNodes(await cluster.aliveNodes());
  assert.deepEqual(targets.map((t) => t.id), ['R2']);
  const send = (hash) => waitForQuorum(cluster.streamToNodes(['R2'], 'a/v/chunk_0', Readable.from([data.subarray(0, 1e6), data.subarray(1e6)]), data.length, hash), copiesNeeded(targets).quorum);
  assert.deepEqual((await send(sha(data))).ok, ['R2']);
  assert.ok(files.get('a/v/chunk_0').equals(data));
  assert.equal((await send(sha('other'))).errors[0].status, 400);
});

test('files from both worlds stay readable', async () => {
  files.set('a/v/part', Buffer.from('abcdef'));
  const blob = { key: 'a/v/part', scheme: 'replica', nodes: ['R2'] };
  for (const mode of ['r2', 'nodes']) {
    const cluster = createCluster({ redis, settings: { mode, bucket } });
    const { readSegment } = createReader({ cluster, requestCheck: async () => {} });
    assert.equal((await readSegment(blob, { offset: 1, length: 3, sha256: sha('bcd') })).toString(), 'bcd', mode);
  }
});

test('with STORAGE=nodes nothing new goes to R2, not even when a zone is down', async () => {
  const node = (id, zone) => ({ id, zone, usedBytes: 0 });
  const alive = [node('A1', 'A'), node('B1', 'B'), { id: 'R2', zone: 'R2', usedBytes: 0, only: false }];
  assert.deepEqual(pickReplicaNodes(alive).map((n) => n.id), ['A1', 'B1']);
  assert.ok(pickEcNodes(alive, 9).every((n) => n.id !== 'R2'));
  assert.deepEqual(copiesNeeded(alive.slice(0, 2)), { quorum: 2, all: 3 });
});

test('the settings: plain words for what is missing or wrong', async () => {
  const env = { STORAGE: 'r2', R2_ENDPOINT: 'https://abc.r2.cloudflarestorage.com/videos', R2_BUCKET: 'videos', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 's' };
  assert.equal(r2Settings(env).bucket.base, 'https://abc.r2.cloudflarestorage.com');             // copied with the bucket name
  assert.throws(() => r2Settings({ ...env, R2_BUCKET: '' }), /R2_BUCKET/);
  assert.throws(() => r2Settings({ STORAGE: 'r3' }), /nodes/);
  assert.equal(r2Settings({}).mode, 'nodes');
  assert.equal(await checkR2(bucket), '');
  assert.equal(files.size, 0);
  assert.match(await checkR2({ ...bucket, secret: 'wrong' }), /R2_SECRET_ACCESS_KEY/);
  assert.match(await checkR2({ ...bucket, name: 'other' }), /no bucket "other"/);
});
