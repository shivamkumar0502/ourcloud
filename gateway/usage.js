import { Account, Usage } from './db.js';
import { planOf } from './plans.js';

const GB = 1024 ** 3;
const month = () => new Date().toISOString().slice(0, 7);   // "2026-12"

// ---------- Counting: in memory, written every 10 seconds (not once per video segment) ----------
let pending = new Map();
export function countBytes(cloudName, bytes) {
  const key = `${cloudName}|${month()}`;
  pending.set(key, (pending.get(key) ?? 0) + bytes);
}

export async function flushUsage() {
  const batch = pending;
  pending = new Map();
  for (const [key, bytes] of batch) {
    const [cloudName, when] = key.split('|');
    try {
      await Usage.updateOne({ cloudName, month: when }, { $inc: { bytes } }, { upsert: true });
    } catch (error) {
      pending.set(key, (pending.get(key) ?? 0) + bytes);      // keep it for the next round
      console.log(`Usage not saved: ${error.message}`);
    }
  }
}

export function startUsageJob() {
  setInterval(flushUsage, 10_000);
  const stop = () => { setTimeout(() => process.exit(0), 3000); flushUsage().finally(() => process.exit(0)); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

// ---------- Limits ----------
export async function streamingOf(account) {
  const saved = await Usage.findOne({ cloudName: account.cloudName, month: month() }).lean();
  const used = (saved?.bytes ?? 0) + (pending.get(`${account.cloudName}|${month()}`) ?? 0);
  return { used, limit: planOf(account).streamingGb * GB };
}

// Asked when a video STARTS, so nobody is cut off in the middle.
// Paying customers get 20% extra before their videos stop: a busy exam week should not break a class.
const answers = new Map();
export async function mayStream(cloudName) {
  const known = answers.get(cloudName);
  if (known && known.until > Date.now()) return known.ok;
  const account = await Account.findOne({ cloudName });
  if (!account) return false;
  const { used, limit } = await streamingOf(account);
  const ok = used < limit * (planOf(account).id === 'free' ? 1 : 1.2);
  if (answers.size > 10_000) answers.clear();
  answers.set(cloudName, { ok, until: Date.now() + 30_000 });
  return ok;
}
export const forgetAnswer = (cloudName) => answers.delete(cloudName);   // after an upgrade
