// Buckets: any file, of any type, on our own storage nodes. Used by the S3 API and by the dashboard.
//
//   StoredFile "notes/ch1.pdf" → FilePart(s) → chunks of 5 MB → Blobs on the nodes
// A chunk of 1 MB or more is cut into 5 + 4 pieces, a smaller one is copied 3 times. Repair, scrubbing and
// "a whole zone is down" work exactly as for videos, because they only know Blobs.
import crypto from 'node:crypto';
import { Blob, Bucket, FilePart, MultipartUpload, StoredFile } from './db.js';
import { cluster } from './cluster.js';
import { requestCheck } from './kafka.js';
import { storageOf } from './storage.js';
import { countBytes } from './usage.js';
import { waitForQuorum } from '../shared/cluster.js';
import { buildEcPart, buildReplicaPart } from '../shared/parts.js';
import { copiesNeeded, inBucket, pickEcNodes, pickReplicaNodes } from '../shared/placement.js';
import { purgeVideo } from '../shared/purge.js';
import { createReader } from '../shared/read.js';
import { EC_DATA, EC_PARITY } from '../shared/settings.js';

export const CHUNK = 5 * 1024 * 1024;                 // never change it: old files are found by counting chunks
const EC_FROM = 1024 * 1024;
const GB = 1024 ** 3;
const { readSegment } = createReader({ cluster, requestCheck });

// code: the name S3 programs know
export class FileError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export const BUCKET_NAME = /^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/;
export function checkKey(key) {
  if (!key || Buffer.byteLength(key) > 1024) throw new FileError(400, 'KeyTooLongError', 'A file name needs 1 to 1024 bytes');
  if (/[\u0000-\u001f\u007f]/.test(key) || !key.isWellFormed()) throw new FileError(400, 'InvalidArgument', 'This file name has characters that are not allowed');
}

// ---------- One chunk ----------
async function storeChunk(cloudName, id, n, data) {
  const key = `${cloudName}/${id}/c${n}`;
  const base = { cloudName, publicId: id, kind: 'part' };
  const alive = await cluster.aliveNodes();

  // Five equal slices: then a small range does not need the whole chunk, and on the nodes no calculation
  const slice = Math.ceil(data.length / EC_DATA);
  const slices = Array.from({ length: EC_DATA }, (_, i) => ({ name: String(i), data: data.subarray(i * slice, (i + 1) * slice) }));

  if (data.length < EC_FROM || inBucket(alive)) {
    const part = buildReplicaPart(data.length < EC_FROM ? [{ name: '0', data }] : slices);
    const targets = pickReplicaNodes(alive);
    const { quorum, all: copies } = copiesNeeded(targets);
    const { ok, all } = await waitForQuorum(cluster.bufferToNodes(targets.map((t) => t.id), key, part.data, part.sha256), quorum);
    if (ok.length < quorum) throw new FileError(503, 'ServiceUnavailable', 'Not enough storage nodes are online. Please try again');
    await Blob.create({ ...base, key, scheme: 'replica', size: data.length, sha256: part.sha256, nodes: ok, segments: part.segments });
    all.then(async (results) => {
      const late = results.filter((r) => r.status === 'fulfilled' && !ok.includes(r.value)).map((r) => r.value);
      if (late.length) await Blob.updateOne({ key }, { $addToSet: { nodes: { $each: late } } });
      if (ok.length + late.length < copies) await requestCheck(key);
    }).catch(() => {});
    return;
  }

  const part = buildEcPart(slices, EC_DATA, EC_PARITY);
  const targets = pickEcNodes(alive, part.pieces.length);
  const results = await Promise.allSettled(part.pieces.map((p, i) => cluster.put(targets[i].id, `${key}/p${i}`, p.data, p.data.length, p.sha256)));
  const pieces = part.pieces.map((p, i) => ({ index: i, node: results[i].status === 'fulfilled' ? targets[i].id : null, sha256: p.sha256 }));
  await Blob.create({ ...base, key, scheme: 'ec', size: part.size, pieceSize: part.pieceSize, pieces, segments: part.segments });
  const missing = pieces.filter((p) => !p.node).length;
  if (missing > 1) throw new FileError(503, 'ServiceUnavailable', 'Not enough storage nodes are online. Please try again');
  if (missing) await requestCheck(key);
}

// ---------- A stream → one FilePart. It belongs to no file yet. ----------
// expected: { size, sha256, md5 } as far as the sender told us
export async function storePart(cloudName, stream, expected, extra = {}) {
  const { size } = expected;
  if (!Number.isSafeInteger(size) || size < 0) throw new FileError(411, 'MissingContentLength', 'The size of the file is missing');
  const storage = await storageOf(cloudName);
  if (size > storage.maxUpload) throw new FileError(400, 'EntityTooLarge', `On the ${storage.planName} plan a file can be at most ${storage.maxUpload / GB} GB`);

  const id = `file_${crypto.randomBytes(12).toString('hex')}`;
  await FilePart.create({ ...extra, _id: id, cloudName, state: 'writing', size, touchedAt: new Date() });      // from now on the space is counted
  try {
    // Counted WITH this part: many uploads at the same moment cannot pass the limit together
    if ((await storageOf(cloudName)).used > storage.limit) throw new FileError(403, 'QuotaExceeded', `Not enough storage: your plan has ${storage.limit / GB} GB. Delete something or choose a bigger plan`);
    const md5 = crypto.createHash('md5');
    const sha256 = crypto.createHash('sha256');
    let waiting = [];
    let held = 0;
    let total = 0;
    let n = 0;
    let touched = Date.now();
    const flush = async (length) => {
      const all = Buffer.concat(waiting);
      waiting = all.length > length ? [all.subarray(length)] : [];
      held = all.length - length;
      await storeChunk(cloudName, id, n++, all.subarray(0, length));
      if (Date.now() - touched > 60_000) { touched = Date.now(); await FilePart.updateOne({ _id: id }, { touchedAt: new Date() }); }
    };
    for await (const bytes of stream) {
      md5.update(bytes);
      sha256.update(bytes);
      total += bytes.length;
      if (total > size) throw new FileError(400, 'IncompleteBody', 'The file is bigger than announced');
      waiting.push(bytes);
      held += bytes.length;
      while (held >= CHUNK) await flush(CHUNK);
    }
    if (total !== size) throw new FileError(400, 'IncompleteBody', 'The file did not arrive completely');
    if (held) await flush(held);
    const etag = md5.digest('hex');
    if (expected.sha256 && sha256.digest('hex') !== expected.sha256) throw new FileError(400, 'XAmzContentSHA256Mismatch', 'The file was damaged on the way (SHA-256)');
    if (expected.md5 && Buffer.from(expected.md5, 'base64').toString('hex') !== etag) throw new FileError(400, 'BadDigest', 'The file was damaged on the way (MD5)');
    return { id, size, etag };
  } catch (error) {
    await trash([id]).catch(() => {});                 // if this fails too, the cleanup finds it later
    throw error;
  }
}

const trash = (ids) => FilePart.updateMany({ _id: { $in: ids } }, { state: 'trash', touchedAt: new Date() });

// ---------- The file appears, in one step. An older one with the same name is replaced. ----------
export async function commitFile(bucket, key, { parts, size, etag, type, headers, meta }) {
  if (!await Bucket.exists({ _id: bucket._id })) { await trash(parts.map((p) => p.id)); throw new FileError(404, 'NoSuchBucket', 'This bucket does not exist'); }
  const file = { size, etag, type: type || 'application/octet-stream', headers, meta, parts, changedAt: new Date() };
  const swap = () => StoredFile.findOneAndUpdate({ bucketId: bucket._id, key }, { $set: file, $setOnInsert: { cloudName: bucket.cloudName } }, { upsert: true, returnDocument: 'before' }).lean();
  // Two new files with the same name at the same moment: one insert fails, and then replaces the other
  const old = await swap().catch((error) => { if (error.code === 11000) return swap(); throw error; });
  await FilePart.updateMany({ _id: { $in: parts.map((p) => p.id) } }, { state: 'used', $unset: { uploadId: 1 } });
  if (old) await trash(old.parts.map((p) => p.id));
  return file;
}

export async function putFile(bucket, key, stream, expected, about) {
  checkKey(key);
  const part = await storePart(bucket.cloudName, stream, expected);
  return commitFile(bucket, key, { ...about, parts: [{ id: part.id, size: part.size }], size: part.size, etag: part.etag });
}

export async function deleteFile(bucket, key) {
  const old = await StoredFile.findOneAndDelete({ bucketId: bucket._id, key }).lean();
  if (old) await trash(old.parts.map((p) => p.id));
  return Boolean(old);
}

// ---------- Reading: bytes start..end (inclusive) ----------
export async function* readFile(file, start = 0, end = file.size - 1) {
  let offset = 0;
  for (const part of file.parts) {
    const partStart = offset;
    offset += part.size;
    if (offset <= start || part.size === 0) continue;
    if (partStart > end) return;
    const from = Math.max(0, start - partStart);
    const to = Math.min(part.size - 1, end - partStart);
    for (let n = Math.floor(from / CHUNK); n <= Math.floor(to / CHUNK); n++) {
      const blob = await Blob.findOne({ key: `${file.cloudName}/${part.id}/c${n}` }).lean();
      if (!blob) throw new Error(`Chunk ${n} of ${part.id} is missing`);
      let at = n * CHUNK;
      const wanted = [];
      for (const seg of blob.segments) {
        if (seg.length && at + seg.length > from && at <= to) wanted.push({ seg, at });
        at += seg.length;
      }
      const pieces = await Promise.all(wanted.map(({ seg }) => readSegment(blob, seg)));     // at most 5 MB in memory
      for (const [i, bytes] of pieces.entries()) yield bytes.subarray(Math.max(0, from - wanted[i].at), Math.min(bytes.length, to - wanted[i].at + 1));
    }
  }
}

// ---------- Sending a file to somebody ----------
// Strangers' files come from OUR address. A web page or an SVG among them must never run as if it were ours.
const SHOWN = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf|text\/plain)\s*(;|$)/i;
const fileName = (key) => encodeURIComponent(key.split('/').filter(Boolean).at(-1) ?? 'file').replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// → { start, end } or null = the whole file
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;              // several ranges, or nonsense: the whole file, as the rules allow
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return null;
  if (start >= size) throw new FileError(416, 'InvalidRange', 'This part of the file does not exist');
  return { start, end };
}

export async function sendFile(req, res, file, { download = false, cache } = {}) {
  const type = file.type;
  res.set({
    ETag: `"${file.etag}"`, 'Last-Modified': new Date(file.changedAt).toUTCString(), 'Accept-Ranges': 'bytes', 'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${SHOWN.test(type) && !download ? 'inline' : 'attachment'}; filename*=UTF-8''${fileName(file.key)}`,
    'Cache-Control': file.headers?.['cache-control'] ?? cache ?? 'private, no-cache',
    ...(!/^application\/pdf/i.test(type) && { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; img-src 'self'; sandbox" }),
  });
  if (file.headers?.['content-encoding']) res.set('Content-Encoding', file.headers['content-encoding']);
  for (const [k, v] of Object.entries(file.meta ?? {})) res.set(`x-amz-meta-${k}`, v);

  const tags = (req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (tags.includes(`"${file.etag}"`) || tags.includes('*')) return res.status(304).end();
  const range = parseRange(req.headers.range, file.size);
  const length = range ? range.end - range.start + 1 : file.size;
  res.set('Content-Length', String(length));
  if (range) { res.status(206); res.set('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`); }
  if (req.method === 'HEAD' || !length) return res.end();

  const bytes = readFile(file, range?.start, range?.end);
  const first = await bytes.next();                     // a problem here can still become a clean error
  const send = async (data) => {
    countBytes(file.cloudName, data.length);
    if (!res.write(data)) await new Promise((resolve) => { const go = () => { res.off('drain', go); res.off('close', go); resolve(); }; res.on('drain', go); res.on('close', go); });
  };
  try {
    await send(first.value);
    for await (const data of bytes) { if (res.destroyed) return; await send(data); }
    res.end();
  } catch (error) {
    console.log(`Sending ${file.key}: ${error.message}`);
    res.destroy();                                      // cut off, so nobody takes half a file for a whole one
  }
}

// ---------- Listing, with "folders" (everything up to the next delimiter counts as one entry) ----------
const LAST = '\u{10FFFF}';
export async function listFiles(bucket, { prefix = '', delimiter = '', after = '', limit = 1000 }) {
  const files = [];
  const folders = [];
  let from = after;
  while (files.length + folders.length <= limit) {
    const want = Math.min(1000, limit + 1 - files.length - folders.length);
    const range = { ...(from >= prefix && from ? { $gt: from } : { $gte: prefix }), ...(prefix && { $lt: prefix + LAST }) };
    const rows = await StoredFile.find({ bucketId: bucket._id, key: range }).sort({ key: 1 }).limit(want).select('key size etag type changedAt').lean();
    let jumped = false;
    for (const row of rows) {
      const cut = delimiter ? row.key.indexOf(delimiter, prefix.length) : -1;
      if (cut < 0) { files.push(row); from = row.key; continue; }
      const folder = row.key.slice(0, cut + delimiter.length);
      from = folder + LAST;                             // do not look at every single file inside
      if (after < folder || !after.startsWith(folder)) folders.push(folder);
      jumped = true;
      break;
    }
    if (!jumped && rows.length < want) return { files, folders, next: null };
  }
  // One too many: it only tells us that there is more
  const names = [...files.map((f) => f.key), ...folders].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const last = names[limit - 1];
  const extra = names[limit];
  return { files: files.filter((f) => f.key !== extra), folders: folders.filter((f) => f !== extra), next: folders.includes(last) ? last + LAST : last };
}

// ---------- Cleaning up ----------
const MINUTE = 60_000;
export async function cleanBuckets(now = Date.now()) {
  // Uploads that never became a file: the program or our server stopped in the middle
  for (const part of await FilePart.find({ state: 'writing', touchedAt: { $lt: new Date(now - 120 * MINUTE) } }).limit(200).lean()) {
    const used = await StoredFile.exists({ 'parts.id': part._id });     // stopped just after the file appeared
    await FilePart.updateOne({ _id: part._id, state: 'writing' }, { state: used ? 'used' : 'trash', touchedAt: new Date() });
  }
  for (const upload of await MultipartUpload.find({ touchedAt: { $lt: new Date(now - 3 * 24 * 60 * MINUTE) } }).limit(200).lean()) await abortUpload(upload._id);
  // The bytes go 5 minutes later: somebody may still be downloading, and a late chunk may still arrive
  for (const part of await FilePart.find({ state: 'trash', touchedAt: { $lt: new Date(now - 5 * MINUTE) } }).limit(200).lean()) {
    const clean = await purgeVideo({ Blob, cluster, cloudName: part.cloudName, publicId: part._id });
    if (clean) await FilePart.deleteOne({ _id: part._id });
  }
}
export async function abortUpload(id) {
  await FilePart.updateMany({ uploadId: id, state: 'multipart' }, { state: 'trash', touchedAt: new Date() });
  await MultipartUpload.deleteOne({ _id: id });
}
export function startBucketCleanup() {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await cleanBuckets(); } catch (error) { console.log(`Bucket cleanup failed: ${error.message}`); } finally { busy = false; }
  }, MINUTE);
}
