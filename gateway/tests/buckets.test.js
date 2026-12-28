// Needs no MongoDB, Redis or storage nodes.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import kafkajs from 'kafkajs';

Object.assign(process.env, { MASTER_KEY: '0'.repeat(64), JWT_SECRET: 'test-secret', KAFKA_BROKER: 'localhost:1' });
kafkajs.Kafka.prototype.producer = () => ({ send: async () => {} });
const { Account, ApiKey, Bucket, FilePart, StoredFile, Usage, Video } = await import('../db.js');
const { redis } = await import('../cluster.js');
const { encrypt, linkSignature } = await import('../crypto.js');
const { checkKey, cleanBuckets, listFiles, parseRange } = await import('../buckets.js');
const { readSignature, unpack } = await import('../s3/sigv4.js');
const { s3 } = await import('../s3/api.js');
const { bucketsRouter } = await import('../routes/buckets.js');

const q = (value) => { const it = { lean: async () => value, then: (ok, no) => Promise.resolve(value).then(ok, no) }; it.select = it.sort = it.limit = () => it; return it; };
const sha = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d, e) => crypto.createHmac('sha256', k).update(d).digest(e);
let role;
let server;
let base;
before(async () => {
  server = express().use('/s3', s3).use(bucketsRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  mock.restoreAll();
  role = 'admin';
  mock.method(ApiKey, 'findOne', async () => ({ _id: 'k', status: 'active', role, cloudName: 'aman-app', secretEncrypted: encrypt('secret') }));
  mock.method(ApiKey, 'updateOne', async () => {});
  mock.method(Bucket, 'findOne', () => q({ _id: 'b1', cloudName: 'aman-app', name: 'my-files', visibility: 'private' }));
  mock.method(Bucket, 'find', () => q([]));
  mock.method(StoredFile, 'findOne', () => q({ cloudName: 'aman-app', key: 'x.html', size: 0, etag: 'e', type: 'text/html', parts: [], changedAt: new Date() }));
  mock.method(StoredFile, 'exists', async () => null);
  mock.method(Account, 'findOne', async () => ({ cloudName: 'aman-app' }));
  mock.method(Usage, 'findOne', () => q(null));
  mock.method(Video, 'aggregate', async () => []);
  mock.method(FilePart, 'aggregate', async () => []);
  mock.method(redis, 'incr', async () => 1);
});

function sign(method, path, { secret = 'secret', at = new Date(), headers = {}, body = '' } = {}) {
  const date = at.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const all = { host: new URL(base).host, 'x-amz-content-sha256': sha(body), 'x-amz-date': date, ...headers };
  const names = Object.keys(all).sort();
  const [p, query = ''] = path.split('?');
  const canonical = [method, p, query, ...names.map((n) => `${n}:${all[n]}`), '', names.join(';'), all['x-amz-content-sha256']].join('\n');
  const scope = `${date.slice(0, 8)}/auto/s3/aws4_request`;
  const key = ['auto', 's3', 'aws4_request'].reduce((k, v) => hmac(k, v), hmac(`AWS4${secret}`, date.slice(0, 8)));
  delete all.host;
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=ak_1/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(key, ['AWS4-HMAC-SHA256', date, scope, sha(canonical)].join('\n'), 'hex')}` };
}
const call = async (method, path, options = {}) => {
  const res = await fetch(base + path, { method, headers: { ...sign(method, path, options), ...options.later }, body: options.body || undefined });
  const text = await res.text();
  return `${res.status} ${/<Code>(\w+)/.exec(text)?.[1] ?? ''}`.trim();
};

test('the signature example from the AWS documentation gives the same result', () => {
  const headers = { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': sha(''), 'x-amz-date': '20130524T000000Z',
    authorization: 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41' };
  const read = readSignature({ method: 'GET', headers }, { pathname: '/test.txt', searchParams: new URLSearchParams() }, Date.UTC(2013, 4, 24));
  read.check('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
  assert.throws(() => read.check('other'), { code: 'SignatureDoesNotMatch' });
});

test('wrong secret, old date, changed address and extra headers are refused', async () => {
  assert.equal(await call('GET', '/s3/'), '200');
  assert.equal(await call('GET', '/s3/', { secret: 'x' }), '403 SignatureDoesNotMatch');
  assert.equal(await call('GET', '/s3/', { at: new Date(Date.now() - 20 * 60_000) }), '403 RequestTimeTooSkewed');
  assert.equal(await call('PUT', '/s3/my-files/a', { later: { 'x-amz-copy-source': '/my-files/secret' } }), '403 AccessDenied');
  assert.equal((await fetch(`${base}/s3/other`, { headers: sign('GET', '/s3/my-files') })).status, 403);
  assert.equal((await fetch(`${base}/s3/my-files/a`)).status, 403);
});

test('each kind of key does only its own work', async () => {
  role = 'read';
  assert.equal(await call('PUT', '/s3/my-files/a'), '403 AccessDenied');
  assert.equal(await call('DELETE', '/s3/my-files/a'), '403 AccessDenied');
  assert.equal(await call('DELETE', '/s3/my-files'), '403 AccessDenied');
  role = 'upload';
  assert.equal(await call('GET', '/s3/my-files/a'), '403 AccessDenied');
  assert.equal(await call('GET', '/s3/'), '403 AccessDenied');
  assert.equal(await call('DELETE', '/s3/my-files/a'), '403 AccessDenied');
  assert.equal(await call('PUT', '/s3/my-files/a', { headers: { 'x-amz-copy-source': '/my-files/b' } }), '403 AccessDenied');
});

test('what we cannot do is refused, never silently ignored', async () => {
  assert.equal(await call('PUT', '/s3/my-files/a?acl='), '501 NotImplemented');
  assert.equal(await call('PUT', '/s3/my-files/a', { headers: { 'if-none-match': '*' } }), '501 NotImplemented');
  assert.equal(await call('PUT', '/s3/my-files?policy='), '405 MethodNotAllowed');
});

test('a file that is too big for the plan is refused before it is sent', async () => {
  const create = mock.method(FilePart, 'create', async () => {});
  const path = '/s3/my-files/big';
  const headers = sign('PUT', path, { headers: { 'x-amz-content-sha256': 'STREAMING-UNSIGNED-PAYLOAD-TRAILER', 'x-amz-decoded-content-length': String(2 * 1024 ** 3) } });
  const res = await fetch(base + path, { method: 'PUT', headers, body: '0\r\n\r\n' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /EntityTooLarge/);
  assert.equal(create.mock.callCount(), 0);
});

test('private files need a link that fits exactly and has not expired', async () => {
  const soon = String(Math.floor(Date.now() / 1000) + 60);
  const past = String(Math.floor(Date.now() / 1000) - 1);
  const open = async (key, expires, signature) => (await fetch(`${base}/files/aman-app/my-files/${key}?expires=${expires}&signature=${signature}`)).status;
  const good = linkSignature('aman-app', 'my-files', 'x.html', soon);
  assert.equal(await open('x.html', soon, good), 200);
  assert.equal(await open('y.html', soon, good), 403);
  assert.equal(await open('x.html', String(Number(soon) + 9), good), 403);
  assert.equal(await open('x.html', past, linkSignature('aman-app', 'my-files', 'x.html', past)), 403);
  assert.equal((await fetch(`${base}/files/aman-app/my-files/x.html`)).status, 403);
});

test("a stranger's web page is downloaded, never shown as ours", async () => {
  mock.method(Bucket, 'findOne', () => q({ _id: 'b1', cloudName: 'aman-app', name: 'my-files', visibility: 'public' }));
  const res = await fetch(`${base}/files/aman-app/my-files/x.html`);
  assert.match(res.headers.get('content-disposition'), /^attachment/);
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('signed pieces: a changed byte, a missing end and a wrong checksum are noticed', async () => {
  const key = Buffer.from('k');
  const make = (parts) => {
    let previous = 'seed';
    return parts.map((data) => {
      previous = hmac(key, ['AWS4-HMAC-SHA256-PAYLOAD', 'D', 'S', previous, sha(''), sha(data)].join('\n'), 'hex');
      return `${data.length.toString(16)};chunk-signature=${previous}\r\n${data}\r\n`;
    }).join('');
  };
  const read = async (text, signed = true) => {
    // One byte at a time: the worst way a network can cut it
    async function* slowly() { for (const b of Buffer.from(text)) yield Buffer.from([b]); }
    const out = [];
    for await (const b of unpack(slowly(), signed && { key, scope: 'S', date: 'D', previous: 'seed' }, false)) out.push(b);
    return Buffer.concat(out).toString();
  };
  const body = make(['hello ', 'world', '']);
  assert.equal(await read(body), 'hello world');
  await assert.rejects(read(body.replace('world', 'w0rld')), { code: 'SignatureDoesNotMatch' });
  await assert.rejects(read(body.slice(0, 60)), { code: 'IncompleteBody' });
  assert.equal(await read('5\r\nhello\r\n0\r\nx-amz-checksum-crc32:NhCmhg==\r\n\r\n', false), 'hello');
  await assert.rejects(read('5\r\nhellO\r\n0\r\nx-amz-checksum-crc32:NhCmhg==\r\n\r\n', false), { code: 'BadDigest' });
});

test('ranges', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-500', 100), { start: 0, end: 99 });
  assert.equal(parseRange('bytes=5-2', 100), null);
  assert.equal(parseRange('bytes=0-1,5-6', 100), null);
  assert.throws(() => parseRange('bytes=100-', 100), { code: 'InvalidRange' });
});

test('listing: folders count once, and no page misses or repeats a name', async () => {
  const keys = ['a', 'b/1', 'b/2', 'b/3', 'c', 'd/x/1', 'd/y', 'z', 'é/1'];
  mock.method(StoredFile, 'find', ({ key }) => { const it = { sort: () => it, limit: (n) => { it.n = n; return it; }, select: () => it, lean: async () => keys.filter((k) => (key.$gt === undefined || k > key.$gt) && (key.$gte === undefined || k >= key.$gte) && (!key.$lt || k < key.$lt)).slice(0, it.n).map((k) => ({ key: k })) }; return it; });
  for (const limit of [1, 2, 3, 100]) {
    const names = [];
    for (let after = ''; after !== null;) { const page = await listFiles({ _id: 'b' }, { delimiter: '/', after, limit }); names.push(...page.files.map((f) => f.key), ...page.folders); after = page.next; }
    assert.deepEqual(names.sort(), ['a', 'b/', 'c', 'd/', 'z', 'é/'].sort(), `limit ${limit}`);
  }
  assert.deepEqual((await listFiles({ _id: 'b' }, { prefix: 'd/', delimiter: '/' })), { files: [{ key: 'd/y' }], folders: ['d/x/'], next: null });
});

test('file names', () => {
  for (const key of ['', 'a\0b', 'a\nb', 'x'.repeat(1025), '\ud800']) assert.throws(() => checkKey(key));
  checkKey('नोट्स/अध्याय 1.pdf');
  checkKey('../../etc/passwd');                          // only a name in the database, never a path on a disk
});

test('the cleanup keeps a part whose file appeared just before a crash', async () => {
  const changes = [];
  const { MultipartUpload } = await import('../db.js');
  mock.method(MultipartUpload, 'find', () => q([]));
  mock.method(FilePart, 'find', ({ state }) => q(state === 'writing' ? [{ _id: 'lost' }, { _id: 'kept' }] : []));
  mock.method(StoredFile, 'exists', async (f) => (f['parts.id'] === 'kept' ? { _id: 1 } : null));
  mock.method(FilePart, 'updateOne', async (f, c) => changes.push([f._id, c.state]));
  await cleanBuckets();
  assert.deepEqual(changes, [['lost', 'trash'], ['kept', 'used']]);
});
