import express from 'express';
import { Account, ApiKey, Video } from '../db.js';
import { hashPassword, verifyPassword, encrypt, newApiKey, newApiSecret } from '../crypto.js';
import { createLoginToken, requireLogin } from '../session.js';
import { createUpload, uploadLimit } from './uploads.js';
import { byEmail, startVerification } from './email.js';
import { mailEnabled } from '../mail.js';
import { ownerPlayToken } from '../playToken.js';
import { StorageFullError, storageOf } from '../storage.js';
import { finishDelete, markDeleted } from '../deleteVideo.js';
import { clientIp, forgive, hit, rateLimit, tooMany } from '../rateLimit.js';
import { newPublicId } from '../../sdk/index.js';

export const accountsRouter = express.Router();
accountsRouter.use(express.json());

// ---------- Account: signup, login, me, logout everywhere ----------

// SIGN UP: create the account and log the person in straight away
accountsRouter.post('/accounts/signup', rateLimit('signup', { max: 10, seconds: 3600 }), async (req, res) => {
  const { email, password, cloudName } = req.body ?? {};

  if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'email and password (8+ characters) are required' });
  }
  if (!/^[a-z0-9-]{3,30}$/.test(cloudName ?? '')) {
    return res.status(400).json({ error: 'cloudName: 3-30 characters, lowercase letters, numbers and -' });
  }

  let account;
  try {
    account = await Account.create({ email: email.trim().toLowerCase(), cloudName, passwordHash: hashPassword(password) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'cloudName or email already taken' });
    throw error;
  }

  startVerification(account).catch((error) => console.log(`Email link failed: ${error.message}`));
  res.status(201).json({ cloudName, ...createLoginToken(account) });
});

const LOGIN_WINDOW = 15 * 60;

// LOG IN: email + password → a token valid for 8 hours
accountsRouter.post('/accounts/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  // Only plain text: an object like {"$gt": ""} would become a MongoDB operator
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email and password are required' });
  }
  // Password guessing: 10 tries per person and address, 50 per address, every 15 minutes
  const ip = clientIp(req);
  const who = `${ip}|${email.toLowerCase().slice(0, 200)}`;
  const wait = await hit('login', who, 10, LOGIN_WINDOW) || await hit('login-ip', ip, 50, LOGIN_WINDOW);
  if (wait) return tooMany(res, wait);

  const account = await Account.findOne(byEmail(email));

  // Same message for "no such email" and "wrong password":
  // don't tell an attacker which emails exist.
  if (!account || !verifyPassword(password, account.passwordHash)) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }

  forgive('login', who, LOGIN_WINDOW);   // the right password: start counting from zero
  res.json({ cloudName: account.cloudName, ...createLoginToken(account) });
});

// WHO AM I: lets the dashboard check its token
accountsRouter.get('/accounts/me', requireLogin, async (req, res) => {
  res.json({
    cloudName: req.account.cloudName,
    email: req.account.email,
    emailVerified: Boolean(req.account.emailVerifiedAt),
    storage: await storageOf(req.cloudName),
  });
});

// LOG OUT EVERYWHERE: every token issued before now stops working
accountsRouter.post('/accounts/logout-all', requireLogin, async (req, res) => {
  await Account.updateOne({ _id: req.account._id }, { $inc: { tokenVersion: 1 } });
  res.json({ message: 'Logged out on all devices' });
});

// When we can send email, an address must be confirmed before the account can store anything
function requireVerified(req, res, next) {
  if (mailEnabled() && !req.account.emailVerifiedAt) {
    return res.status(403).json({ error: 'Please confirm your email first. We sent you a link' });
  }
  next();
}

// ---------- API keys: managed by a LOGGED-IN person ----------

// Creates a key, saves its secret encrypted, and returns the secret ONCE
async function createKey(cloudName, role) {
  const apiKey = newApiKey();
  const apiSecret = newApiSecret();
  await ApiKey.create({ apiKey, cloudName, role, secretEncrypted: encrypt(apiSecret) });
  return { apiKey, apiSecret, role, warning: 'Save apiSecret now. It will never be shown again.' };
}

// CREATE a key
accountsRouter.post('/keys', requireLogin, requireVerified, rateLimit('keys', { max: 30, seconds: 3600, by: (req) => req.cloudName }), async (req, res) => {
  const role = req.body?.role;
  if (!['admin', 'upload', 'read'].includes(role)) {
    return res.status(400).json({ error: 'role must be admin, upload or read' });
  }
  res.status(201).json(await createKey(req.cloudName, role));
});

// LIST keys (never shows secrets)
accountsRouter.get('/keys', requireLogin, async (req, res) => {
  const keys = await ApiKey.find({ cloudName: req.cloudName })
    .select('apiKey role status lastUsedAt createdAt -_id');
  res.json(keys);
});

// REVOKE a key
accountsRouter.delete('/keys/:apiKey', requireLogin, async (req, res) => {
  const result = await ApiKey.updateOne(
    { apiKey: req.params.apiKey, cloudName: req.cloudName },
    { status: 'revoked' },
  );
  if (result.matchedCount === 0) return res.status(404).json({ error: 'Key not found' });
  res.json({ revoked: req.params.apiKey });
});

// ---------- Videos: for the dashboard ----------

const VISIBILITIES = ['public', 'private'];
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_GB || 2) * 1024 ** 3;

// START an upload from the dashboard. The person is logged in, so no API key or signed URL is needed.
// After this, the browser uses the same /uploads/... routes as every other app.
accountsRouter.post('/videos', requireLogin, requireVerified, async (req, res) => {
  const { totalSize, title, visibility = 'public' } = req.body ?? {};
  if (!Number.isInteger(totalSize) || totalSize < 1) {
    return res.status(400).json({ error: 'totalSize (in bytes) is required' });
  }
  if (totalSize > MAX_UPLOAD_BYTES) {
    return res.status(413).json({ error: `Videos can be at most ${MAX_UPLOAD_BYTES / 1024 ** 3} GB` });
  }
  if (title !== undefined && typeof title !== 'string') {
    return res.status(400).json({ error: 'title must be text' });
  }
  if (!VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'visibility must be public or private' });
  const wait = await uploadLimit(req.cloudName);
  if (wait) return tooMany(res, wait);

  try {
    res.status(201).json(await createUpload({
      cloudName: req.cloudName,
      publicId: newPublicId(),
      totalSize,
      visibility,
      title: title?.trim().slice(0, 200) || undefined,
    }));
  } catch (error) {
    if (error instanceof StorageFullError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

// What the dashboard shows about one video
const toRow = (v) => ({
  publicId: v.publicId,
  title: v.title,
  status: v.status,
  visibility: v.visibility ?? 'public',
  playToken: v.visibility === 'private' ? ownerPlayToken(v.cloudName, v.publicId) : undefined,
  size: v.totalSize,
  duration: v.source?.duration,
  qualities: (v.renditions || []).map((r) => r.name),
  error: v.error,
  createdAt: v.createdAt,
});

accountsRouter.get('/videos', requireLogin, async (req, res) => {
  const videos = await Video.find({ cloudName: req.cloudName, status: { $ne: 'DELETING' } })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.json(videos.map(toRow));
});

accountsRouter.get('/videos/:publicId', requireLogin, async (req, res) => {
  const video = await Video.findOne({ cloudName: req.cloudName, publicId: req.params.publicId, status: { $ne: 'DELETING' } }).lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  res.json(toRow(video));
});

// Make a video private or public
accountsRouter.patch('/videos/:publicId', requireLogin, async (req, res) => {
  const visibility = req.body?.visibility;
  if (!VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'visibility must be public or private' });
  const video = await Video.findOneAndUpdate(
    { cloudName: req.cloudName, publicId: req.params.publicId, status: { $ne: 'DELETING' } },
    { visibility },
    { returnDocument: 'after' },
  ).lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  res.json(toRow(video));
});

// DELETE a video, in any state. It disappears at once; its files are deleted in the background.
accountsRouter.delete('/videos/:publicId', requireLogin, async (req, res) => {
  const video = await markDeleted(req.cloudName, req.params.publicId);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  finishDelete(video).catch((error) => console.log(`Delete ${video.publicId}: ${error.message} (will try again)`));
  res.status(202).json({ deleted: video.publicId });
});
