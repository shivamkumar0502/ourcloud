import express from 'express';
import { Account, ApiKey, Member, Video } from '../db.js';
import { hashPassword, verifyPassword, encrypt, newApiKey, newApiSecret } from '../crypto.js';
import { createLoginToken, requireAdmin, requireLogin } from '../session.js';
import { createUpload, uploadLimit } from './uploads.js';
import { byEmail, startVerification } from './email.js';
import { mailEnabled } from '../mail.js';
import { planOf } from '../plans.js';
import { streamingOf } from '../usage.js';
import { FileTooBigError, StorageFullError, storageOf } from '../storage.js';
import { queueEvent } from '../webhooks.js';
import { findFolder } from '../folders.js';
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

  if (await Member.exists({ email: email.trim().toLowerCase() })) return res.status(409).json({ error: 'cloudName or email already taken' });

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

  const account = await Account.findOne(byEmail(email)) ?? await Member.findOne(byEmail(email));

  // Same message for "no such email" and "wrong password":
  // don't tell an attacker which emails exist.
  if (!account || !verifyPassword(password, account.passwordHash)) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }

  forgive('login', who, LOGIN_WINDOW);   // the right password: start counting from zero
  res.json({ cloudName: account.cloudName, ...createLoginToken(account) });
});

async function countVideos(cloudName) {
  const groups = await Video.aggregate([
    { $match: { cloudName, status: { $ne: 'DELETING' } } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const of = (...statuses) => groups.filter((g) => statuses.includes(g._id)).reduce((sum, g) => sum + g.count, 0);
  return { ready: of('READY'), inProgress: of('UPLOADING', 'UPLOADED', 'PROCESSING'), failed: of('FAILED') };
}

// WHO AM I: lets the dashboard check its token
accountsRouter.get('/accounts/me', requireLogin, async (req, res) => {
  res.json({
    cloudName: req.account.cloudName,
    email: req.person.email,
    role: req.role,
    emailVerified: req.role !== 'owner' || Boolean(req.account.emailVerifiedAt),   // members came through a link in their mail
    plan: planOf(req.account),
    storage: await storageOf(req.cloudName),
    streaming: await streamingOf(req.account),
    videos: await countVideos(req.cloudName),
  });
});

// LOG OUT EVERYWHERE: every token issued before now stops working
accountsRouter.post('/accounts/logout-all', requireLogin, async (req, res) => {
  await (req.role === 'owner' ? Account : Member).updateOne({ _id: req.person._id }, { $inc: { tokenVersion: 1 } });
  res.json({ message: 'Logged out on all devices' });
});

// When we can send email, an address must be confirmed before the account can store anything
export function requireVerified(req, res, next) {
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
accountsRouter.post('/keys', requireAdmin, requireVerified, rateLimit('keys', { max: 30, seconds: 3600, by: (req) => req.cloudName }), async (req, res) => {
  const role = req.body?.role;
  if (!['admin', 'upload', 'read'].includes(role)) {
    return res.status(400).json({ error: 'role must be admin, upload or read' });
  }
  res.status(201).json(await createKey(req.cloudName, role));
});

// LIST keys (never shows secrets)
accountsRouter.get('/keys', requireAdmin, async (req, res) => {
  const keys = await ApiKey.find({ cloudName: req.cloudName })
    .select('apiKey role status lastUsedAt createdAt -_id');
  res.json(keys);
});

// REVOKE a key
accountsRouter.delete('/keys/:apiKey', requireAdmin, async (req, res) => {
  const result = await ApiKey.updateOne(
    { apiKey: req.params.apiKey, cloudName: req.cloudName },
    { status: 'revoked' },
  );
  if (result.matchedCount === 0) return res.status(404).json({ error: 'Key not found' });
  res.json({ revoked: req.params.apiKey });
});

// ---------- Videos: for the dashboard ----------

const VISIBILITIES = ['public', 'private'];

// START an upload from the dashboard. The person is logged in, so no API key or signed URL is needed.
// After this, the browser uses the same /uploads/... routes as every other app.
accountsRouter.post('/videos', requireLogin, requireVerified, async (req, res) => {
  const { totalSize, title, folderId, visibility = 'public' } = req.body ?? {};
  if (!Number.isInteger(totalSize) || totalSize < 1) {
    return res.status(400).json({ error: 'totalSize (in bytes) is required' });
  }
  if (title !== undefined && typeof title !== 'string') {
    return res.status(400).json({ error: 'title must be text' });
  }
  if (!VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'visibility must be public or private' });
  if (folderId && !await findFolder(req.cloudName, folderId)) return res.status(404).json({ error: 'Folder not found' });
  const wait = await uploadLimit(req.cloudName);
  if (wait) return tooMany(res, wait);

  try {
    res.status(201).json(await createUpload({
      cloudName: req.cloudName,
      publicId: newPublicId(),
      totalSize,
      visibility,
      folderId: folderId || undefined,
      title: title?.trim().slice(0, 200) || undefined,
    }));
  } catch (error) {
    if (error instanceof StorageFullError || error instanceof FileTooBigError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

// DELETE a video, in any state. It disappears at once; its files are deleted in the background.
accountsRouter.delete('/videos/:publicId', requireLogin, async (req, res) => {
  const video = await markDeleted(req.cloudName, req.params.publicId);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  queueEvent(req.cloudName, 'video.deleted', { publicId: video.publicId, title: video.title });
  finishDelete(video).catch((error) => console.log(`Delete ${video.publicId}: ${error.message} (will try again)`));
  res.status(202).json({ deleted: video.publicId });
});
