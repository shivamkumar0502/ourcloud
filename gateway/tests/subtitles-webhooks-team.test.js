// Needs no MongoDB, Redis or Kafka.   Run:  npm test
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import kafkajs from 'kafkajs';

Object.assign(process.env, { MASTER_KEY: '0'.repeat(64), JWT_SECRET: 'test-secret', KAFKA_BROKER: 'localhost:1' });
delete process.env.SMTP_URL;
kafkajs.Kafka.prototype.producer = () => ({ send: async () => {} });

const { Account, ApiKey, EmailToken, Member, Subtitle, Usage, Video, Webhook, WebhookDelivery } = await import('../db.js');
const { redis } = await import('../cluster.js');
const { encrypt, hashPassword } = await import('../crypto.js');
const { createLoginToken } = await import('../session.js');
const { ownerPlayToken } = await import('../playToken.js');
const { deliver, isPublicIp, urlProblem, WAITS } = await import('../webhooks.js');
const { signWebhook, verifyWebhook } = await import('../../sdk/index.js');
const { readSubtitles, writeVtt } = await import('../../shared/vtt.js');
const { accountsRouter } = await import('../routes/accounts.js');
const { billingRouter } = await import('../routes/billing.js');
const { emailRouter } = await import('../routes/email.js');
const { subtitlesRouter } = await import('../routes/subtitles.js');
const { teamRouter } = await import('../routes/team.js');
const { webhooksRouter } = await import('../routes/webhooks.js');

const ID = 'b'.repeat(24);
const account = { _id: 'a1', cloudName: 'aman-app', email: 'aman@example.com', tokenVersion: 0 };
const lean = (value) => { const q = { lean: async () => value, then: (ok) => ok(value) }; q.select = q.sort = q.limit = () => q; return q; };
let member;
let server;
let base;
before(async () => {
  server = express().use(subtitlesRouter).use(accountsRouter).use(emailRouter).use(billingRouter).use(teamRouter).use(webhooksRouter).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  mock.restoreAll();
  delete process.env.WEBHOOK_ALLOW_LOCAL;
  member = { _id: ID, cloudName: 'aman-app', email: 'ed@example.com', role: 'editor', tokenVersion: 0 };
  mock.method(redis, 'incr', async () => 1);
  mock.method(redis, 'expire', async () => {});
  mock.method(redis, 'del', async () => {});
  mock.method(redis, 'get', async () => '1');
  mock.method(Account, 'findOne', async (f) => (f.email && !f.email.$in.includes(account.email) ? null : account));
  mock.method(Member, 'findOne', async (f) => (member && (f._id === ID || f.email === member.email || f.email?.$in?.includes(member.email)) ? member : null));
  mock.method(Video, 'findOne', () => lean({ status: 'READY', source: { hasAudio: true, duration: 600 } }));
  mock.method(Subtitle, 'findOne', () => lean(null));
  mock.method(Subtitle, 'find', () => lean([]));
});
const as = (person) => (method, path, body, type = 'application/json') => fetch(base + path, {
  method, headers: { 'Content-Type': type, Authorization: `Bearer ${createLoginToken(person).token}` }, body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
});
const owner = as(account);

// ---------- Team ----------
test('an editor cannot touch keys, webhooks, billing or the team', async () => {
  const editor = as(member);
  for (const [method, path] of [['GET', '/keys'], ['POST', '/keys'], ['GET', '/webhooks'], ['GET', '/billing'], ['POST', '/billing/order'], ['GET', '/team'], ['POST', '/team/invites'], ['DELETE', `/team/${ID}`]]) {
    assert.equal((await editor(method, path, method === 'GET' ? undefined : {})).status, 403, `${method} ${path}`);
  }
  assert.equal((await editor('GET', '/videos/vid_1/subtitles')).status === 403, false);
});

test('an admin has keys and webhooks, but not billing or the team', async () => {
  member.role = 'admin';
  mock.method(ApiKey, 'find', () => lean([]));
  mock.method(Webhook, 'find', () => lean([]));
  const admin = as(member);
  assert.equal((await admin('GET', '/keys')).status, 200);
  assert.equal((await admin('GET', '/webhooks')).status, 200);
  assert.equal((await admin('GET', '/billing')).status, 403);
  assert.equal((await admin('GET', '/team')).status, 403);
});

test('a removed member is out at once, and cannot turn into the owner', async () => {
  const editor = as({ ...member });
  member = null;
  assert.equal((await editor('GET', '/videos/vid_1/subtitles')).status, 401);
});

test('a role in the login token is never trusted, only the one in the database', async () => {
  assert.equal((await as({ ...member, role: 'admin' })('GET', '/keys')).status, 403);
});

test('members log in with their own password', async () => {
  member.passwordHash = hashPassword('editor-pass');
  assert.equal((await owner('POST', '/accounts/login', { email: 'ed@example.com', password: 'editor-pass' })).status, 200);
  assert.equal((await owner('POST', '/accounts/login', { email: 'ed@example.com', password: 'wrong' })).status, 401);
});

test('invitations: plan limit, known emails and one use', async () => {
  const create = mock.method(EmailToken, 'create', async () => {});
  mock.method(EmailToken, 'deleteMany', async () => {});
  mock.method(EmailToken, 'find', () => lean([]));
  mock.method(console, 'log', () => {});
  let members = 0;
  mock.method(Member, 'countDocuments', async () => members);
  assert.equal((await owner('POST', '/team/invites', { email: ' New@Example.com', role: 'editor' })).status, 201);
  assert.equal(create.mock.calls[0].arguments[0].email, 'new@example.com');
  assert.equal(create.mock.calls[0].arguments[0].cloudName, 'aman-app');
  assert.equal((await owner('POST', '/team/invites', { email: 'ed@example.com', role: 'editor' })).status, 409);
  assert.equal((await owner('POST', '/team/invites', { email: 'x@y.z', role: 'owner' })).status, 400);
  members = 1;                                                             // Free: one member
  assert.equal((await owner('POST', '/team/invites', { email: 'x@y.z', role: 'editor' })).status, 403);

  let invite = { cloudName: 'aman-app', email: 'new@example.com', role: 'editor' };
  mock.method(EmailToken, 'findOneAndDelete', async (f) => { if (f.kind !== 'invite') return null; const i = invite; invite = null; return i; });
  const made = mock.method(Member, 'create', async (m) => ({ ...m, _id: ID, tokenVersion: 0 }));
  assert.equal((await owner('POST', '/team/join', { token: 't', password: 'long-enough', role: 'admin', cloudName: 'other' })).status, 201);
  assert.equal(made.mock.calls[0].arguments[0].role, 'editor');
  assert.equal(made.mock.calls[0].arguments[0].cloudName, 'aman-app');
  assert.equal((await owner('POST', '/team/join', { token: 't', password: 'long-enough' })).status, 400);
});

test('resetting the password of a member does not touch the owner', async () => {
  mock.method(EmailToken, 'findOneAndDelete', async () => ({ memberId: ID }));
  const tokens = mock.method(EmailToken, 'deleteMany', async () => {});
  const change = mock.method(Member, 'updateOne', async () => {});
  const other = mock.method(Account, 'updateOne', async () => {});
  assert.equal((await owner('POST', '/accounts/reset-password', { token: 't', password: 'long-enough' })).status, 200);
  assert.deepEqual(change.mock.calls[0].arguments[0], { _id: ID });
  assert.equal(other.mock.callCount(), 0);
  assert.deepEqual(tokens.mock.calls[0].arguments[0], { memberId: ID });
});

// ---------- Webhooks ----------
test('webhooks never go to our own network', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2002:7f00:1::', '64:ff9b::7f00:1', 'ff02::1']) assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(isPublicIp(ip), true, ip);
  for (const url of ['http://example.com', 'https://localhost/x', 'https://127.0.0.1', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://redis:6379', 'https://a:b@example.com', 'file:///etc/passwd', 'nonsense']) assert.notEqual(urlProblem(url), '', url);
  assert.equal(urlProblem('https://example.com/hook?x=1'), '');
});

test('a name that points to our own network is refused while connecting', async () => {
  mock.method(Webhook, 'findOne', () => lean({ url: 'https://localtest.example/hook', secretEncrypted: encrypt('s') }));
  const { default: dns } = await import('node:dns');
  mock.method(dns, 'lookup', (host, options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]));
  const update = mock.method(WebhookDelivery, 'updateOne', async () => {});
  await deliver({ _id: ID, webhookId: ID, attempts: 1, event: 'test', data: {} });
  assert.match(update.mock.calls[0].arguments[1].answer, /not a public address/);
});

test('delivery: signed, repeated with longer waits, and given up in the end', async () => {
  process.env.WEBHOOK_ALLOW_LOCAL = '1';
  const got = [];
  let status = 200;
  const customer = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    got.push({ body, header: req.headers['x-ourcloud-signature'] });
    res.statusCode = status;
    res.end();
  }).listen(0);
  await new Promise((resolve) => customer.once('listening', resolve));
  mock.method(Webhook, 'findOne', () => lean({ url: `http://localhost:${customer.address().port}/hook`, secretEncrypted: encrypt('whsec_1') }));
  const update = mock.method(WebhookDelivery, 'updateOne', async () => {});
  const last = () => update.mock.calls.at(-1).arguments[1];
  const message = { _id: ID, webhookId: ID, attempts: 1, event: 'video.ready', data: { publicId: 'vid_1' } };

  await deliver(message);
  assert.equal(last().status, 'sent');
  assert.equal(verifyWebhook(got[0].body, got[0].header, 'whsec_1').data.publicId, 'vid_1');
  assert.throws(() => verifyWebhook(got[0].body, got[0].header, 'other'));
  assert.throws(() => verifyWebhook(got[0].body.replace('vid_1', 'vid_2'), got[0].header, 'whsec_1'));

  status = 500;
  await deliver(message);
  assert.equal(last().status, undefined);
  assert.ok(Math.abs(last().nextAt - Date.now() - WAITS[0]) < 5000);
  status = 302;                                                            // redirects are not followed
  await deliver({ ...message, attempts: WAITS.length + 1 });
  assert.deepEqual(last(), { status: 'failed', answer: '302' });
  customer.close();
});

test('an old webhook is refused, so nobody can send it again later', () => {
  const body = '{"id":"1"}';
  assert.throws(() => verifyWebhook(body, signWebhook(body, 's', Date.now() - 10 * 60_000), 's'), /too old/);
  for (const bad of [undefined, '', 't=1', 't=1,v1=xyz']) assert.throws(() => verifyWebhook(body, bad, 's'));
});

// ---------- Subtitles ----------
test('SRT and VTT files are read, and foreign markup is dropped', () => {
  const srt = '\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n<b>नमस्ते</b> & hi\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,250\r\nLine one\r\nLine two\r\n';
  const cues = readSubtitles(srt);
  assert.deepEqual(cues, [{ start: 1.5, end: 3, text: 'नमस्ते & hi' }, { start: 60, end: 62.25, text: 'Line one\nLine two' }]);
  const vtt = writeVtt(cues);
  assert.match(vtt, /^WEBVTT\n\n00:00:01\.500 --> 00:00:03\.000\nनमस्ते &amp; hi\n/);
  assert.deepEqual(readSubtitles(vtt), cues);
  assert.deepEqual(readSubtitles('WEBVTT\n\nSTYLE\n::cue{}\n\n01:02.5 --> 01:03.000 line:0\n<script>x</script>ok'), [{ start: 62.5, end: 63, text: 'xok' }]);
  assert.deepEqual(readSubtitles('<html>not subtitles</html>'), []);
});

test('AI minutes are taken in one step, for each language, and the limit holds', async () => {
  const updates = [];
  let room = 1;
  mock.method(Usage, 'updateOne', async (filter, change) => { updates.push({ filter, change }); return { modifiedCount: change.$inc ? room : 0 }; });
  mock.method(Subtitle, 'findOneAndUpdate', async () => ({ _id: ID }));
  const res = await owner('POST', '/videos/vid_1/subtitles', { spoken: 'hi', english: true });
  assert.equal(res.status, 202);
  assert.deepEqual((await res.json()).queued, ['hi', 'en']);
  assert.equal(updates[1].change.$inc.subtitleMinutes, 20);                 // 10 minutes, two languages
  assert.equal(updates[1].filter.$expr.$lte[1], 30);
  room = 0;
  assert.equal((await owner('POST', '/videos/vid_1/subtitles', { spoken: 'hi' })).status, 403);
  assert.equal((await owner('POST', '/videos/vid_1/subtitles', { spoken: 'constructor' })).status, 400);
});

test('the AI never writes over a file that somebody uploaded', async () => {
  mock.method(Subtitle, 'findOne', () => lean({ lang: 'hi' }));
  assert.equal((await owner('POST', '/videos/vid_1/subtitles', { spoken: 'hi' })).status, 409);
});

test('subtitles of a private video need a valid link', async () => {
  mock.method(Video, 'findOne', () => lean({ status: 'READY', visibility: 'private' }));
  mock.method(ApiKey, 'findOne', () => lean(null));
  const find = mock.method(Subtitle, 'find', () => lean([{ lang: 'hi' }]));
  for (const path of ['subtitles.json', 'subtitles/hi.vtt', 's/1.abc.def/subtitles.json', 's/1.abc.def/subtitles/hi.vtt']) {
    assert.equal((await fetch(`${base}/play/aman-app/vid_1/${path}`)).status, 403, path);
  }
  assert.equal(find.mock.callCount(), 0);
  const token = ownerPlayToken('aman-app', 'vid_1');
  const ok = await fetch(`${base}/play/aman-app/vid_1/s/${token}/subtitles.json`);
  assert.deepEqual(await ok.json(), [{ lang: 'hi', label: 'Hindi' }]);
  assert.equal((await fetch(`${base}/play/aman-app/vid_2/s/${token}/subtitles.json`)).status, 403);   // another video
});
