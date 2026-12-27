import express from 'express';
import { Account, EmailToken, Member } from '../db.js';
import { hashPassword } from '../crypto.js';
import { createLoginToken, requireOwner } from '../session.js';
import { rateLimit } from '../rateLimit.js';
import { planOf } from '../plans.js';
import { isId } from '../folders.js';
import { mailEnabled, sendInviteEmail } from '../mail.js';
import { byEmail, createToken, useToken } from './email.js';

export const teamRouter = express.Router();
teamRouter.use('/team', express.json());

const ROLES = ['admin', 'editor'];
const WEEK = 7 * 24 * 3600;
const openInvites = (cloudName) => EmailToken.find({ kind: 'invite', cloudName, expiresAt: { $gt: new Date() } }).lean();
const taken = async (email) => Boolean(await Account.findOne(byEmail(email)) || await Member.findOne({ email }));

teamRouter.get('/team', requireOwner, async (req, res) => {
  const [members, invites] = await Promise.all([Member.find({ cloudName: req.cloudName }).sort({ createdAt: 1 }).lean(), openInvites(req.cloudName)]);
  res.json({
    limit: planOf(req.account).members,
    mail: mailEnabled(),
    members: members.map((m) => ({ id: String(m._id), email: m.email, role: m.role, since: m.createdAt })),
    invites: invites.map((i) => ({ id: String(i._id), email: i.email, role: i.role, expiresAt: i.expiresAt })),
  });
});

teamRouter.post('/team/invites', requireOwner, rateLimit('invite', { max: 20, seconds: 3600, by: (req) => req.cloudName }), async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = req.body?.role;
  if (!/^\S+@\S+$/.test(email) || email.length > 200) return res.status(400).json({ error: 'A valid email is required' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'role must be admin or editor' });
  if (await taken(email)) return res.status(409).json({ error: 'This email already has an ourcloud login. One email can belong to one cloud only' });

  await EmailToken.deleteMany({ kind: 'invite', cloudName: req.cloudName, email });       // a new invite replaces the old one
  const { members: limit, name } = planOf(req.account);
  const used = await Member.countDocuments({ cloudName: req.cloudName }) + (await openInvites(req.cloudName)).length;
  if (used >= limit) return res.status(403).json({ error: `The ${name} plan has room for ${limit} team ${limit === 1 ? 'member' : 'members'}` });

  sendInviteEmail(email, await createToken('invite', WEEK, { email, role, cloudName: req.cloudName }), { cloudName: req.cloudName, from: req.account.email });
  res.status(201).json({ email, role });
});

teamRouter.delete('/team/invites/:id', requireOwner, async (req, res) => {
  if (isId(req.params.id)) await EmailToken.deleteOne({ _id: req.params.id, kind: 'invite', cloudName: req.cloudName });
  res.json({ deleted: req.params.id });
});

teamRouter.patch('/team/:id', requireOwner, async (req, res) => {
  if (!ROLES.includes(req.body?.role)) return res.status(400).json({ error: 'role must be admin or editor' });
  const result = isId(req.params.id) && await Member.updateOne({ _id: req.params.id, cloudName: req.cloudName }, { role: req.body.role });
  if (!result?.matchedCount) return res.status(404).json({ error: 'Member not found' });
  res.json({ id: req.params.id, role: req.body.role });
});

// Works at once: every request looks the member up again
teamRouter.delete('/team/:id', requireOwner, async (req, res) => {
  const result = isId(req.params.id) && await Member.deleteOne({ _id: req.params.id, cloudName: req.cloudName });
  if (!result?.deletedCount) return res.status(404).json({ error: 'Member not found' });
  res.json({ deleted: req.params.id });
});

// The link in the invitation: choose a password, and you are in
teamRouter.post('/team/join', rateLimit('join', { max: 30, seconds: 3600 }), async (req, res) => {
  const { token, password } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'The password needs at least 8 characters' });
  const invite = typeof token === 'string' && await useToken(token, 'invite');
  if (!invite) return res.status(400).json({ error: 'This invitation has expired or was already used. Ask for a new one' });
  if (await taken(invite.email)) return res.status(409).json({ error: 'This email already has an ourcloud login' });
  const member = await Member.create({ cloudName: invite.cloudName, email: invite.email, role: invite.role, passwordHash: hashPassword(password) });
  res.status(201).json({ cloudName: member.cloudName, ...createLoginToken(member) });
});
