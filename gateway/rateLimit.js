import { isIPv6 } from 'node:net';
import { redis } from './cluster.js';

// Counts in Redis, so the limit also holds with several Gateways.
// Returns 0 if the call is allowed, or how many seconds to wait.
export async function hit(name, id, max, seconds) {
  const window = Math.floor(Date.now() / 1000 / seconds);
  const key = `limit:${name}:${id}:${window}`;
  let timer;
  try {
    const count = await Promise.race([
      redis.incr(key),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Redis is slow')), 1000); }),
    ]);
    if (count === 1) redis.expire(key, seconds).catch(() => {});
    return count > max ? (window + 1) * seconds - Math.floor(Date.now() / 1000) : 0;
  } catch (error) {
    console.log(`Rate limit skipped: ${error.message}`);   // Redis down: better no limit than nobody can log in
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

export const forgive = (name, id, seconds) =>
  redis.del(`limit:${name}:${id}:${Math.floor(Date.now() / 1000 / seconds)}`).catch(() => {});

// One person at home owns a whole IPv6 /64 block, so count the block, not the single address
export function clientIp(req) {
  const ip = (req.ip ?? '').replace(/^::ffff:/, '');
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill('0');
  return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`;
}

export function tooMany(res, wait) {
  const minutes = Math.ceil(wait / 60);
  res.setHeader('Retry-After', String(wait));
  return res.status(429).json({ error: `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` });
}

// Use it on a route like:  rateLimit('signup', { max: 10, seconds: 3600 })
export function rateLimit(name, { max, seconds, by = clientIp }) {
  return async (req, res, next) => {
    const wait = await hit(name, by(req), max, seconds);
    return wait ? tooMany(res, wait) : next();
  };
}
