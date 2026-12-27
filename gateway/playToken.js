import { ApiKey } from './db.js';
import { decrypt, safeEqual } from './crypto.js';
import { createPlayToken } from '../sdk/index.js';

const OWNER = 'owner';                       // signed by us, for the logged-in owner in the dashboard
const ownerSecret = () => `play:${process.env.JWT_SECRET}`;
const SIX_HOURS = 6 * 3600;

// Valid for 6 to 12 hours. The time is rounded, so the dashboard gets the same link again and the browser can cache.
export function ownerPlayToken(cloud, publicId) {
  const expires = (Math.floor(Date.now() / 1000 / SIX_HOURS) + 2) * SIX_HOURS;
  return createPlayToken({ cloud, publicId, signer: OWNER, expires, secret: ownerSecret() });
}

// Returns '' if this token may watch this video, or the reason why not
export async function checkPlayToken(token, cloud, publicId) {
  const [expires, signer, signature, name, more] = String(token ?? '').split('.');
  if (!signature || more !== undefined || !/^\d{1,12}$/.test(expires)) return 'This video is private';

  let secret = ownerSecret();
  if (signer !== OWNER) {
    const key = await ApiKey.findOne({ apiKey: signer }).lean();
    if (!key || key.status !== 'active' || key.cloudName !== cloud || !['read', 'admin'].includes(key.role)) {
      return 'This video is private';
    }
    secret = decrypt(key.secretEncrypted);
  }
  const viewer = name && Buffer.from(name, 'base64url').toString();
  if (!safeEqual(token, createPlayToken({ cloud, publicId, signer, expires, viewer, secret }))) return 'This video is private';
  if (Date.now() / 1000 > Number(expires)) return 'This link has expired';
  return '';
}
