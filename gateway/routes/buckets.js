// Buckets for the dashboard, and the links under which anybody can open files.
import express from 'express';
import { Bucket, StoredFile } from '../db.js';
import { linkSignature, safeEqual } from '../crypto.js';
import { requireAdmin, requireLogin } from '../session.js';
import { mayStream } from '../usage.js';
import { deleteFile, FileError, listFiles, putFile, sendFile } from '../buckets.js';
import { createBucket, deleteBucket } from '../s3/api.js';

export const bucketsRouter = express.Router();
const run = (work) => async (req, res) => {
  try { await work(req, res); } catch (error) {
    if (res.headersSent) return res.destroy();
    if (!(error instanceof FileError)) console.log(`${req.method} ${req.path}: ${error.stack}`);
    res.removeHeader('Content-Length');
    if (!req.readableEnded && req.method === 'PUT') res.set('Connection', 'close');
    res.status(error instanceof FileError ? error.status : 500).json({ error: error instanceof FileError ? error.message : 'Something went wrong. Please try again' });
  }
};
const own = async (req) => {
  const bucket = await Bucket.findOne({ cloudName: req.cloudName, name: req.params.name }).lean();
  if (!bucket) throw new FileError(404, 'NoSuchBucket', 'This bucket does not exist');
  return bucket;
};
const path = (bucket, key) => `/files/${bucket.cloudName}/${bucket.name}/${key.split('/').map(encodeURIComponent).join('/')}`;

// ---------- Open a file:  /files/<cloud>/<bucket>/<name>   private: ?expires=...&signature=... ----------
bucketsRouter.get('/files/:cloud/:name/*key', run(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const { cloud, name } = req.params;
  const key = req.params.key.join('/');
  const bucket = await Bucket.findOne({ cloudName: cloud, name }).lean();
  const missing = () => new FileError(404, 'NoSuchKey', 'This file does not exist');
  if (!bucket) throw missing();
  if (bucket.visibility !== 'public') {
    const { expires, signature } = req.query;
    if (!/^\d{10}$/.test(expires ?? '') || Number(expires) < Date.now() / 1000 || !safeEqual(signature ?? '', linkSignature(cloud, name, key, expires))) {
      throw new FileError(403, 'AccessDenied', 'This file is private, or the link has expired');
    }
  }
  const file = await StoredFile.findOne({ bucketId: bucket._id, key }).lean();
  if (!file) throw missing();
  if (!await mayStream(cloud)) throw new FileError(403, 'AccessDenied', 'This account has used all of its streaming for this month');
  // Short, because the owner can replace a file or make the bucket private
  await sendFile(req, res, file, { cache: bucket.visibility === 'public' ? 'public, max-age=300' : 'private, max-age=60', download: req.query.download === '1' });
}));

// ---------- Dashboard ----------
bucketsRouter.get('/buckets', requireLogin, run(async (req, res) => {
  const [buckets, sizes] = await Promise.all([
    Bucket.find({ cloudName: req.cloudName }).sort({ name: 1 }).lean(),
    StoredFile.aggregate([{ $match: { cloudName: req.cloudName } }, { $group: { _id: '$bucketId', files: { $sum: 1 }, bytes: { $sum: '$size' } } }]),
  ]);
  const by = new Map(sizes.map((s) => [String(s._id), s]));
  res.json({
    endpoint: process.env.S3_URL || `http://localhost:${process.env.PORT}/s3`,
    buckets: buckets.map((b) => ({ name: b.name, visibility: b.visibility, files: by.get(String(b._id))?.files ?? 0, bytes: by.get(String(b._id))?.bytes ?? 0, createdAt: b.createdAt })),
  });
}));
bucketsRouter.post('/buckets', express.json(), requireAdmin, run(async (req, res) => {
  const { name, visibility = 'private' } = req.body ?? {};
  if (typeof name !== 'string' || !['public', 'private'].includes(visibility)) throw new FileError(400, 'InvalidArgument', 'Give the bucket a name');
  const bucket = await createBucket(req.account, name, visibility);
  res.status(201).json({ name: bucket.name, visibility });
}));
bucketsRouter.patch('/buckets/:name', express.json(), requireAdmin, run(async (req, res) => {
  const bucket = await own(req);
  const { visibility } = req.body ?? {};
  if (!['public', 'private'].includes(visibility)) throw new FileError(400, 'InvalidArgument', 'visibility must be public or private');
  await Bucket.updateOne({ _id: bucket._id }, { visibility });
  res.json({ name: bucket.name, visibility });
}));
bucketsRouter.delete('/buckets/:name', requireAdmin, run(async (req, res) => { await deleteBucket(await own(req)); res.json({ deleted: req.params.name }); }));

bucketsRouter.get('/buckets/:name/files', requireLogin, run(async (req, res) => {
  const bucket = await own(req);
  const text = (v) => (typeof v === 'string' ? v.slice(0, 1100) : '');
  const { files, folders, next } = await listFiles(bucket, { prefix: text(req.query.prefix), delimiter: '/', after: text(req.query.after), limit: 200 });
  res.json({ visibility: bucket.visibility, files: files.map((f) => ({ key: f.key, size: f.size, type: f.type, changedAt: f.changedAt })), folders, next });
}));
bucketsRouter.put('/buckets/:name/files/*key', requireLogin, run(async (req, res) => {
  const file = await putFile(await own(req), req.params.key.join('/'), req, { size: Number(req.headers['content-length'] ?? NaN) }, { type: String(req.headers['content-type'] ?? '').slice(0, 200) });
  res.status(201).json({ size: file.size, etag: file.etag });
}));
bucketsRouter.delete('/buckets/:name/files/*key', requireLogin, run(async (req, res) => {
  if (!await deleteFile(await own(req), req.params.key.join('/'))) throw new FileError(404, 'NoSuchKey', 'This file does not exist');
  res.json({ deleted: true });
}));
// A link to one file. For a private bucket it works for a while only.
bucketsRouter.get('/buckets/:name/link', requireLogin, run(async (req, res) => {
  const bucket = await own(req);
  const { key } = req.query;
  if (typeof key !== 'string' || !key) throw new FileError(400, 'InvalidArgument', 'key is missing');
  if (bucket.visibility === 'public') return res.json({ path: path(bucket, key) });
  const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 24));
  const expires = String(Math.floor(Date.now() / 1000) + hours * 3600);
  res.json({ path: `${path(bucket, key)}?expires=${expires}&signature=${linkSignature(bucket.cloudName, bucket.name, key, expires)}`, expiresAt: new Date(expires * 1000) });
}));
