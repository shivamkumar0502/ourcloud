import jwt from 'jsonwebtoken';
import { Account, Member } from './db.js';

const JWT_SECRET = process.env.JWT_SECRET;
const EXPIRES_IN = process.env.LOGIN_TOKEN_EXPIRES_IN || '8h';

// Called after a successful login or signup
// person: the Account (owner) or a Member
export function createLoginToken(person) {
  const token = jwt.sign(
    { cloudName: person.cloudName, tokenVersion: person.tokenVersion, ...(person.role && { member: String(person._id) }) },
    JWT_SECRET,
    { expiresIn: EXPIRES_IN },             // the expiry goes INSIDE the signed data
  );
  const { exp } = jwt.decode(token);       // exp = expiry time, in seconds
  return { token, expiresAt: new Date(exp * 1000) };
}

// Middleware for routes only a logged-in person may use
export async function requireLogin(req, res, next) {
  // 1. Expect the header:  Authorization: Bearer <token>
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in' });

  // 2. Check the signature and the expiry
  let data;
  try {
    data = jwt.verify(token, JWT_SECRET);
  } catch (error) {
    const message = error.name === 'TokenExpiredError'
      ? 'Your session has expired, please log in again'
      : 'Invalid login token';
    return res.status(401).json({ error: message });
  }

  // 3. Was this person logged out everywhere after the token was made?
  const account = await Account.findOne({ cloudName: data.cloudName });
  const member = data.member ? await Member.findOne({ _id: data.member, cloudName: data.cloudName }) : null;
  const person = data.member ? member : account;           // a removed member is nobody
  if (!account || !person || person.tokenVersion !== data.tokenVersion) {
    return res.status(401).json({ error: 'You have been logged out, please log in again' });
  }

  // Remember who is logged in, for the route handler
  req.account = account;                                   // the cloud: plan, limits, billing
  req.person = person;                                     // who is sitting there
  req.role = member ? member.role : 'owner';
  req.cloudName = account.cloudName;
  next();
}

// owner: everything. admin: videos, API keys, webhooks. editor: only videos.
const may = (roles, text) => (req, res, next) => (roles.includes(req.role) ? next() : res.status(403).json({ error: text }));
export const requireAdmin = [requireLogin, may(['owner', 'admin'], 'Only the owner and admins can do this')];
export const requireOwner = [requireLogin, may(['owner'], 'Only the owner can do this')];
