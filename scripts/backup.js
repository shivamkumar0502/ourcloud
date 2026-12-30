// node backup.js put  < dump     stores a backup of the database in R2, one per day of the month (so 31 at most)
// node backup.js get 07 > dump   gives the one of the 7th back
import { createR2, r2Settings } from '../shared/r2.js';
import crypto from 'node:crypto';

const [action, day = String(new Date().getUTCDate()).padStart(2, '0')] = process.argv.slice(2);
if (!['put', 'get'].includes(action) || !/^\d\d$/.test(day)) { console.error('Use: put, or get <two digits of the day>'); process.exit(2); }
const { bucket } = r2Settings();
const r2 = createR2(bucket);
const key = `backups/mongo-day-${day}.archive.gz`;
if (action === 'put') {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  const dump = Buffer.concat(parts);
  // An empty or broken dump must never replace a good one
  if (dump.length < 200 || dump.readUInt16BE(0) !== 0x1f8b) { console.error('The dump is empty, nothing was stored'); process.exit(1); }
  await r2.put(key, dump, dump.length, crypto.createHash('sha256').update(dump).digest('hex'));
  console.log(`${new Date().toISOString()} ${key} ${dump.length} bytes`);
} else {
  process.stdout.write(await r2.getBuffer(key));
}
