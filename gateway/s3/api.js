// The S3 API: aws-cli, rclone, Cyberduck, boto3 and every AWS SDK can use our buckets.
// Address: <gateway>/s3   Access key and secret: an API key from the dashboard   Region: any   Path style
import crypto from 'node:crypto';
import express from 'express';
import { Account, ApiKey, Bucket, FilePart, MultipartUpload, StoredFile } from '../db.js';
import { decrypt } from '../crypto.js';
import { planOf } from '../plans.js';
import { mayStream } from '../usage.js';
import { mailEnabled } from '../mail.js';
import { abortUpload, BUCKET_NAME, checkKey, commitFile, deleteFile, FileError, listFiles, putFile, readFile, sendFile, storePart } from '../buckets.js';
import { bodyOf, isPresigned, readSignature } from './sigv4.js';

const no = (status, code, message) => new FileError(status, code, message);
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
const unesc = (v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d{1,7});/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
const tags = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);
const NS = ' xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
const xml = (res, body, status = 200) => { const text = `<?xml version="1.0" encoding="UTF-8"?>\n${body}`; res.status(status).type('application/xml').set('Content-Length', String(Buffer.byteLength(text))).end(text); };
const iso = (d) => new Date(d).toISOString();

// ---------- What each kind of key may do ----------
const MAY = { read: ['read'], upload: ['write'], admin: ['read', 'write', 'manage'] };
const allow = (ctx, what) => { if (!MAY[ctx.role].includes(what)) throw no(403, 'AccessDenied', `A "${ctx.role}" key cannot do this`); };

async function login(req, url) {
  const signature = readSignature(req, url);
  const key = await ApiKey.findOne({ apiKey: signature.accessKey });
  if (!key || key.status !== 'active') throw no(403, 'InvalidAccessKeyId', 'This API key does not exist, or was revoked');
  const signing = signature.check(decrypt(key.secretEncrypted));
  ApiKey.updateOne({ _id: key._id }, { lastUsedAt: new Date() }).catch(() => {});
  return { cloudName: key.cloudName, role: key.role, signing };
}

async function readXml(req, ctx) {
  const { stream, expected } = bodyOf(req, ctx.signing);
  const parts = [];
  let size = 0;
  for await (const bytes of stream) { size += bytes.length; if (size > 2 * 1024 * 1024) throw no(400, 'MalformedXML', 'Too long'); parts.push(bytes); }
  const body = Buffer.concat(parts);
  if (expected.sha256 && crypto.createHash('sha256').update(body).digest('hex') !== expected.sha256) throw no(400, 'XAmzContentSHA256Mismatch', 'The body was changed on the way');
  return body.toString();
}

function about(req) {
  const h = req.headers;
  const meta = Object.fromEntries(Object.entries(h).filter(([k]) => k.startsWith('x-amz-meta-')).map(([k, v]) => [k.slice(11), v]));
  if (JSON.stringify(meta).length > 4096) throw no(400, 'MetadataTooLarge', 'The metadata is too long');
  const encoding = (h['content-encoding'] ?? '').split(',').map((e) => e.trim()).filter((e) => e && e !== 'aws-chunked').join(', ');
  return { type: h['content-type'], meta, headers: { ...(h['cache-control'] && { 'cache-control': h['cache-control'] }), ...(encoding && { 'content-encoding': encoding }) } };
}

export async function createBucket(account, name, visibility = 'private') {
  if (!BUCKET_NAME.test(name)) throw no(400, 'InvalidBucketName', 'A bucket name has 3 to 63 small letters, numbers and "-"');
  if (mailEnabled() && !account.emailVerifiedAt) throw no(403, 'AccessDenied', 'Confirm your email address first');
  const plan = planOf(account);
  if (await Bucket.countDocuments({ cloudName: account.cloudName }) >= plan.buckets) throw no(400, 'TooManyBuckets', `The ${plan.name} plan has room for ${plan.buckets} buckets`);
  try { return await Bucket.create({ cloudName: account.cloudName, name, visibility }); } catch (error) {
    if (error.code === 11000) throw no(409, 'BucketAlreadyOwnedByYou', 'You already have a bucket with this name');
    throw error;
  }
}
export async function deleteBucket(bucket) {
  if (await StoredFile.exists({ bucketId: bucket._id })) throw no(409, 'BucketNotEmpty', 'The bucket is not empty. Delete its files first');
  await Bucket.deleteOne({ _id: bucket._id });
  for (const u of await MultipartUpload.find({ bucketId: bucket._id }).lean()) await abortUpload(u._id);
}

// ---------- Requests without a bucket, or without a file name ----------
async function onService(req, res, ctx) {
  if (req.method !== 'GET') throw no(405, 'MethodNotAllowed', 'Not possible here');
  allow(ctx, 'read');
  const all = await Bucket.find({ cloudName: ctx.cloudName }).sort({ name: 1 }).lean();
  xml(res, `<ListAllMyBucketsResult${NS}><Owner><ID>${ctx.cloudName}</ID><DisplayName>${ctx.cloudName}</DisplayName></Owner><Buckets>${all.map((b) => `<Bucket><Name>${b.name}</Name><CreationDate>${iso(b.createdAt)}</CreationDate></Bucket>`).join('')}</Buckets></ListAllMyBucketsResult>`);
}

async function onBucket(req, res, ctx, name, url) {
  const q = url.searchParams;
  if (req.method === 'PUT' && ![...q.keys()].some((k) => !k.startsWith('x-') && !k.startsWith('X-'))) {
    allow(ctx, 'manage');
    await createBucket(await Account.findOne({ cloudName: ctx.cloudName }), name);
    return res.set('Location', `/${name}`).set('Content-Length', '0').end();
  }
  const bucket = await Bucket.findOne({ cloudName: ctx.cloudName, name }).lean();
  if (!bucket) throw no(404, 'NoSuchBucket', 'This bucket does not exist');
  if (req.method === 'HEAD') return res.end();
  if (req.method === 'DELETE' && !q.size) { allow(ctx, 'manage'); await deleteBucket(bucket); return res.status(204).end(); }

  if (req.method === 'POST' && q.has('delete')) {
    allow(ctx, 'manage');
    const body = await readXml(req, ctx);
    const keys = tags(body, 'Object').map((o) => unesc(tags(o, 'Key')[0] ?? ''));
    if (!keys.length || keys.length > 1000) throw no(400, 'MalformedXML', 'Between 1 and 1000 files');
    for (const key of keys) await deleteFile(bucket, key);
    const quiet = tags(body, 'Quiet')[0] === 'true';
    return xml(res, `<DeleteResult${NS}>${quiet ? '' : keys.map((k) => `<Deleted><Key>${esc(k)}</Key></Deleted>`).join('')}</DeleteResult>`);
  }
  if (req.method !== 'GET') throw no(405, 'MethodNotAllowed', 'Not possible here');
  allow(ctx, 'read');
  if (q.has('location')) return xml(res, `<LocationConstraint${NS}></LocationConstraint>`);
  if (q.has('versioning')) return xml(res, `<VersioningConfiguration${NS}></VersioningConfiguration>`);
  if (q.has('uploads')) {
    const ups = await MultipartUpload.find({ bucketId: bucket._id }).sort({ key: 1 }).limit(1000).lean();
    return xml(res, `<ListMultipartUploadsResult${NS}><Bucket>${name}</Bucket><IsTruncated>false</IsTruncated>${ups.map((u) => `<Upload><Key>${esc(u.key)}</Key><UploadId>${u._id}</UploadId><Initiated>${iso(u.touchedAt)}</Initiated></Upload>`).join('')}</ListMultipartUploadsResult>`);
  }
  for (const other of ['acl', 'policy', 'cors', 'lifecycle', 'tagging', 'versions', 'encryption', 'website', 'notification', 'replication', 'object-lock', 'logging', 'publicAccessBlock']) if (q.has(other)) throw no(501, 'NotImplemented', `"${other}" is not supported`);

  const v2 = q.get('list-type') === '2';
  const prefix = q.get('prefix') ?? '';
  const delimiter = q.get('delimiter') ?? '';
  const limit = Math.min(1000, Math.max(0, Number(q.get('max-keys') ?? 1000)));
  if (!Number.isInteger(limit)) throw no(400, 'InvalidArgument', 'max-keys must be a number');
  const token = q.get('continuation-token');
  const after = v2 ? (token ? Buffer.from(token, 'base64url').toString() : q.get('start-after') ?? '') : q.get('marker') ?? '';
  const { files, folders, next } = limit ? await listFiles(bucket, { prefix, delimiter, after, limit }) : { files: [], folders: [], next: null };
  const name_ = q.get('encoding-type') === 'url' ? (v) => encodeURIComponent(v).replace(/%2F/g, '/') : esc;
  xml(res, `<ListBucketResult${NS}><Name>${name}</Name><Prefix>${name_(prefix)}</Prefix>${delimiter && `<Delimiter>${name_(delimiter)}</Delimiter>`}<MaxKeys>${limit}</MaxKeys>${
    q.get('encoding-type') === 'url' ? '<EncodingType>url</EncodingType>' : ''}${v2 ? `<KeyCount>${files.length + folders.length}</KeyCount>` : `<Marker>${name_(after)}</Marker>`}<IsTruncated>${Boolean(next)}</IsTruncated>${
    next ? (v2 ? `<NextContinuationToken>${Buffer.from(next).toString('base64url')}</NextContinuationToken>` : `<NextMarker>${name_(next)}</NextMarker>`) : ''}${
    files.map((f) => `<Contents><Key>${name_(f.key)}</Key><LastModified>${iso(f.changedAt)}</LastModified><ETag>&quot;${f.etag}&quot;</ETag><Size>${f.size}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')}${
    folders.map((f) => `<CommonPrefixes><Prefix>${name_(f)}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
}

// ---------- One file ----------
async function onFile(req, res, ctx, bucketName, key, url) {
  const q = url.searchParams;
  const { method } = req;
  allow(ctx, method === 'GET' || method === 'HEAD' ? 'read' : method === 'DELETE' && !q.has('uploadId') ? 'manage' : 'write');
  const bucket = await Bucket.findOne({ cloudName: ctx.cloudName, name: bucketName }).lean();
  if (!bucket) throw no(404, 'NoSuchBucket', 'This bucket does not exist');
  checkKey(key);
  for (const other of ['acl', 'tagging', 'retention', 'legal-hold', 'torrent', 'attributes', 'restore', 'select', 'versionId']) if (q.has(other)) throw no(501, 'NotImplemented', `"${other}" is not supported`);
  if (method !== 'GET' && method !== 'HEAD' && (req.headers['if-match'] || req.headers['if-none-match'])) throw no(501, 'NotImplemented', 'Conditional writes are not supported');
  if (req.headers['x-amz-server-side-encryption-customer-algorithm']) throw no(501, 'NotImplemented', 'Your own encryption keys are not supported');

  // ---------- Big files, in parts ----------
  if (q.has('uploadId') || q.has('uploads')) return onMultipart(req, res, ctx, bucket, key, q);

  if (method === 'PUT') {
    const from = req.headers['x-amz-copy-source'];
    if (from) {
      allow(ctx, 'read');
      const source = await sourceFile(ctx, from);
      const same = (req.headers['x-amz-metadata-directive'] ?? 'COPY') === 'COPY';
      const file = await putFile(bucket, key, readFile(source), { size: source.size }, same ? { type: source.type, headers: source.headers, meta: source.meta } : about(req));
      return xml(res, `<CopyObjectResult${NS}><LastModified>${iso(file.changedAt)}</LastModified><ETag>&quot;${file.etag}&quot;</ETag></CopyObjectResult>`);
    }
    const { stream, expected } = bodyOf(req, ctx.signing);
    const file = await putFile(bucket, key, stream, expected, about(req));
    return res.set({ ETag: `"${file.etag}"`, 'Content-Length': '0' }).end();
  }
  if (method === 'DELETE') { await deleteFile(bucket, key); return res.status(204).end(); }
  if (method !== 'GET' && method !== 'HEAD') throw no(405, 'MethodNotAllowed', 'Not possible here');

  const file = await StoredFile.findOne({ bucketId: bucket._id, key }).lean();
  if (!file) throw no(404, 'NoSuchKey', 'This file does not exist');
  if (method === 'GET' && !await mayStream(ctx.cloudName)) throw no(403, 'AccessDenied', 'This account has used all of its streaming for this month');
  return sendFile(req, res, file, { download: /^attachment/i.test(q.get('response-content-disposition') ?? '') });
}

async function sourceFile(ctx, header) {
  const [name, ...rest] = decodeURIComponent(header.split('?')[0]).replace(/^\//, '').split('/');
  const bucket = await Bucket.findOne({ cloudName: ctx.cloudName, name }).lean();
  const file = bucket && await StoredFile.findOne({ bucketId: bucket._id, key: rest.join('/') }).lean();
  if (!file) throw no(404, 'NoSuchKey', 'The file to copy does not exist');
  return file;
}

async function onMultipart(req, res, ctx, bucket, key, q) {
  const { method } = req;
  const { cloudName } = ctx;
  if (method === 'POST' && q.has('uploads')) {
    const _id = crypto.randomBytes(18).toString('hex');
    await MultipartUpload.create({ _id, cloudName, bucketId: bucket._id, key, ...about(req), touchedAt: new Date() });
    return xml(res, `<InitiateMultipartUploadResult${NS}><Bucket>${bucket.name}</Bucket><Key>${esc(key)}</Key><UploadId>${_id}</UploadId></InitiateMultipartUploadResult>`);
  }
  const uploadId = q.get('uploadId') ?? '';
  const upload = await MultipartUpload.findOne({ _id: uploadId, bucketId: bucket._id, key }).lean();
  if (!upload) throw no(404, 'NoSuchUpload', 'This upload does not exist, or is finished');

  if (method === 'PUT') {
    const number = Number(q.get('partNumber'));
    if (!Number.isInteger(number) || number < 1 || number > 10_000) throw no(400, 'InvalidArgument', 'partNumber must be between 1 and 10000');
    let part;
    if (req.headers['x-amz-copy-source']) {
      allow(ctx, 'read');
      const source = await sourceFile(ctx, req.headers['x-amz-copy-source']);
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers['x-amz-copy-source-range'] ?? `bytes=0-${source.size - 1}`);
      if (!m || Number(m[2]) >= source.size || Number(m[1]) > Number(m[2])) throw no(400, 'InvalidRange', 'This part of the file does not exist');
      part = await storePart(cloudName, readFile(source, Number(m[1]), Number(m[2])), { size: m[2] - m[1] + 1 }, { uploadId, number });
    } else {
      const { stream, expected } = bodyOf(req, ctx.signing);
      part = await storePart(cloudName, stream, expected, { uploadId, number });
    }
    // Sent again: the newer one counts
    await FilePart.updateMany({ uploadId, number, state: 'multipart' }, { state: 'trash', touchedAt: new Date() });
    await FilePart.updateOne({ _id: part.id }, { state: 'multipart', etag: part.etag });
    const still = await MultipartUpload.updateOne({ _id: uploadId }, { touchedAt: new Date() });
    if (!still.matchedCount) { await FilePart.updateOne({ _id: part.id }, { state: 'trash', touchedAt: new Date() }); throw no(404, 'NoSuchUpload', 'This upload was cancelled'); }
    if (req.headers['x-amz-copy-source']) return xml(res, `<CopyPartResult${NS}><LastModified>${iso(new Date())}</LastModified><ETag>&quot;${part.etag}&quot;</ETag></CopyPartResult>`);
    return res.set({ ETag: `"${part.etag}"`, 'Content-Length': '0' }).end();
  }
  if (method === 'DELETE') { await abortUpload(uploadId); return res.status(204).end(); }

  const have = await FilePart.find({ uploadId, state: 'multipart' }).sort({ number: 1 }).lean();
  if (method === 'GET') {
    return xml(res, `<ListPartsResult${NS}><Bucket>${bucket.name}</Bucket><Key>${esc(key)}</Key><UploadId>${uploadId}</UploadId><IsTruncated>false</IsTruncated>${have.map((p) => `<Part><PartNumber>${p.number}</PartNumber><LastModified>${iso(p.touchedAt)}</LastModified><ETag>&quot;${p.etag}&quot;</ETag><Size>${p.size}</Size></Part>`).join('')}</ListPartsResult>`);
  }
  if (method !== 'POST') throw no(405, 'MethodNotAllowed', 'Not possible here');

  const wanted = tags(await readXml(req, ctx), 'Part').map((p) => ({ number: Number(tags(p, 'PartNumber')[0]), etag: unesc(tags(p, 'ETag')[0] ?? '').replace(/"/g, '') }));
  if (!wanted.length) throw no(400, 'MalformedXML', 'No parts are listed');
  const byNumber = new Map(have.map((p) => [p.number, p]));
  const parts = wanted.map((w, i) => {
    if (i && w.number <= wanted[i - 1].number) throw no(400, 'InvalidPartOrder', 'The parts are not in order');
    const part = byNumber.get(w.number);
    if (!part || part.etag !== w.etag) throw no(400, 'InvalidPart', `Part ${w.number} is missing or different`);
    return part;
  });
  if (parts.slice(0, -1).some((p) => p.size < 5 * 1024 * 1024)) throw no(400, 'EntityTooSmall', 'Every part but the last needs at least 5 MB');
  const etag = `${crypto.createHash('md5').update(Buffer.concat(parts.map((p) => Buffer.from(p.etag, 'hex')))).digest('hex')}-${parts.length}`;
  // Only one "complete" wins
  if (!(await MultipartUpload.deleteOne({ _id: uploadId })).deletedCount) throw no(404, 'NoSuchUpload', 'This upload is finished');
  await FilePart.updateMany({ _id: { $in: parts.map((p) => p._id) } }, { state: 'writing', touchedAt: new Date() });     // a crash now: the cleanup decides
  await FilePart.updateMany({ uploadId, state: 'multipart' }, { state: 'trash', touchedAt: new Date() });                  // parts nobody listed
  await commitFile(bucket, key, { parts: parts.map((p) => ({ id: p._id, size: p.size })), size: parts.reduce((s, p) => s + p.size, 0), etag, type: upload.type, headers: upload.headers, meta: upload.meta });
  xml(res, `<CompleteMultipartUploadResult${NS}><Bucket>${bucket.name}</Bucket><Key>${esc(key)}</Key><ETag>&quot;${etag}&quot;</ETag></CompleteMultipartUploadResult>`);
}

// ---------- The entrance ----------
export const s3 = express.Router();
s3.use(async (req, res) => {
  const requestId = crypto.randomBytes(8).toString('hex').toUpperCase();
  res.set({ 'x-amz-request-id': requestId, Server: 'ourcloud' });
  try {
    // Browsers may use signed links from any website. There are no cookies, so this opens nothing.
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, x-amz-request-id' });
    if (req.method === 'OPTIONS') return res.set({ 'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? '*', 'Access-Control-Max-Age': '3600' }).status(204).end();
    let url;
    let path;
    try { url = new URL(`http://x${req.originalUrl}`); path = req.originalUrl.split('?')[0].slice('/s3'.length).split('/').map(decodeURIComponent); } catch { throw no(400, 'InvalidURI', 'This address is not valid'); }
    url = { pathname: req.originalUrl.split('?')[0], searchParams: url.searchParams };      // new URL() would resolve "..", the signature must not
    const [, bucket = '', ...rest] = path;
    const key = rest.join('/');
    const ctx = await login(req, url);
    if (isPresigned(url)) for (const k of [...url.searchParams.keys()]) if (/^x-amz-(algorithm|credential|date|expires|signedheaders|signature|content-sha256|security-token)$/i.test(k) || k === 'x-id') url.searchParams.delete(k);
    url.searchParams.delete('x-id');
    if (!bucket) return await onService(req, res, ctx);
    if (!key) return await onBucket(req, res, ctx, bucket, url);
    return await onFile(req, res, ctx, bucket, key, url);
  } catch (error) {
    const known = error instanceof FileError;
    if (!known) console.log(`S3 ${req.method} ${requestId}: ${error.stack}`);
    if (res.headersSent) return res.destroy();
    for (const h of ['Content-Length', 'Content-Range', 'Content-Disposition', 'Cache-Control', 'ETag', 'Last-Modified', 'Content-Encoding']) res.removeHeader(h);
    // The rest of a refused upload is not read
    if (!req.readableEnded && !['GET', 'HEAD'].includes(req.method)) { res.set('Connection', 'close'); }
    if (req.method === 'HEAD') return res.status(known ? error.status : 500).end();
    xml(res, `<Error><Code>${known ? error.code : 'InternalError'}</Code><Message>${esc(known ? error.message : 'Something went wrong. Please try again')}</Message><RequestId>${requestId}</RequestId></Error>`, known ? error.status : 500);
  }
});
