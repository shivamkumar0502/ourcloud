import express from 'express';
import crypto from 'node:crypto';
import { Account, EmailToken, Member } from '../db.js';
import { hashPassword } from '../crypto.js';
import { requireOwner } from '../session.js';
import { clientIp, hit, rateLimit, tooMany } from '../rateLimit.js';
import { sendResetEmail, sendVerifyEmail } from '../mail.js';

export const emailRouter = express.Router();
emailRouter.use(express.json());

const HOUR = 3600;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Old accounts keep the capital letters they signed up with, new ones are always lowercase
export const byEmail = (email) => ({ email: { $in: [email, email.trim().toLowerCase()] } });

// We store only the hash: somebody who reads our database cannot use the links
export async function createToken(kind, seconds, fields) {
  const token = crypto.randomBytes(32).toString('base64url');
  await EmailToken.create({ hash: sha256(token), kind, expiresAt: new Date(Date.now() + seconds * 1000), ...fields });
  return token;
}

// Finds and deletes in one step, so a link can never be used twice
export const useToken = (token, kind) => EmailToken.findOneAndDelete({ hash: sha256(token), kind, expiresAt: { $gt: new Date() } });

export async function startVerification(account) {
  sendVerifyEmail(account.email, await createToken('verify', 24 * HOUR, { accountId: account._id, email: account.email }));
}

emailRouter.post('/accounts/resend-verification', requireOwner,
  rateLimit('verify', { max: 5, seconds: HOUR, by: (req) => req.cloudName }), async (req, res) => {
    if (!req.account.emailVerifiedAt) await startVerification(req.account);
    res.json({ message: 'Email sent' });
  });

emailRouter.post('/accounts/verify-email', rateLimit('verify-ip', { max: 30, seconds: HOUR }), async (req, res) => {
  const found = typeof req.body?.token === 'string' && await useToken(req.body.token, 'verify');
  if (!found) return res.status(400).json({ error: 'This link has expired or was already used' });
  await Account.updateOne({ _id: found.accountId, email: found.email }, { emailVerifiedAt: new Date() });
  res.json({ message: 'Email confirmed' });
});

emailRouter.post('/accounts/forgot-password', async (req, res) => {
  const email = req.body?.email;
  if (typeof email !== 'string' || !email.trim()) return res.status(400).json({ error: 'email is required' });
  const wait = await hit('forgot-ip', clientIp(req), 10, HOUR) || await hit('forgot', email.trim().toLowerCase().slice(0, 200), 3, HOUR);
  if (wait) return tooMany(res, wait);

  // Answer first, work later: neither the text nor the time shows whether this account exists
  res.json({ message: 'If this account exists, we sent an email' });
  try {
    const account = await Account.findOne(byEmail(email));
    const member = account ? null : await Member.findOne(byEmail(email));
    if (account) sendResetEmail(account.email, await createToken('reset', HOUR, { accountId: account._id }));
    if (member) sendResetEmail(member.email, await createToken('reset', HOUR, { memberId: member._id }));
  } catch (error) {
    console.log(`Password reset failed: ${error.message}`);
  }
});

emailRouter.post('/accounts/reset-password', rateLimit('reset-ip', { max: 30, seconds: HOUR }), async (req, res) => {
  const { token, password } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'The password needs at least 8 characters' });
  }
  const found = typeof token === 'string' && await useToken(token, 'reset');
  if (!found) return res.status(400).json({ error: 'This link has expired or was already used' });

  // tokenVersion + 1 logs out every device: if somebody stole the account, they are out now.
  // Opening the link also proves that the email address is real.
  const change = { $set: { passwordHash: hashPassword(password) }, $inc: { tokenVersion: 1 } };
  if (found.memberId) {
    await Member.updateOne({ _id: found.memberId }, change);
    await EmailToken.deleteMany({ memberId: found.memberId });
  } else {
    change.$set.emailVerifiedAt = new Date();
    await Account.updateOne({ _id: found.accountId }, change);
    await EmailToken.deleteMany({ accountId: found.accountId });
  }
  res.json({ message: 'Password changed' });
});
