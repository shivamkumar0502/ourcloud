// Talks to live-server/. Many students ask for the same file at the same moment: ask once, answer all.
const BASE = () => process.env.LIVE_SERVER_URL || 'http://localhost:4000';
const headers = () => ({ 'x-internal-token': process.env.INTERNAL_TOKEN });

export const ingest = (id, take, seq, body) => fetch(`${BASE()}/ingest/${id}/${take}/${seq}`, { method: 'POST', body, headers: headers(), signal: AbortSignal.timeout(30_000) });

const MAX_BYTES = 200 * 1024 * 1024;
const files = new Map();                    // path → { until, bytes: Promise }
let held = 0;
function forget(path) { held -= files.get(path)?.size ?? 0; files.delete(path); }

export function liveFile(path) {
  const known = files.get(path);
  if (known && known.until > Date.now()) return known.bytes;
  if (known) forget(path);
  const entry = { size: 0, until: Date.now() + (path.endsWith('.ts') ? 60_000 : 900) };
  entry.bytes = fetch(`${BASE()}/hls/${path}`, { headers: headers(), signal: AbortSignal.timeout(10_000) }).then(async (res) => {
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`live server: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (files.get(path) === entry) { entry.size = bytes.length; held += bytes.length; }
    for (const [old, e] of files) {         // oldest first
      if (held <= MAX_BYTES && e.until > Date.now()) break;
      if (old !== path) forget(old);
    }
    return bytes;
  });
  entry.bytes.then((bytes) => { if (!bytes && files.get(path) === entry) forget(path); }, () => { if (files.get(path) === entry) forget(path); });
  files.set(path, entry);
  return entry.bytes;
}

// The same for small questions to the database, asked for every segment of every student
const answers = new Map();
export function remember(key, ms, ask) {
  const known = answers.get(key);
  if (known && known.until > Date.now()) return known.value;
  if (answers.size > 20_000) answers.clear();
  const value = Promise.resolve(ask());     // a real promise: a Mongoose query can be awaited only once
  answers.set(key, { value, until: Date.now() + ms });
  value.catch(() => answers.delete(key));
  return value;
}
export const forgetRoom = (id) => { answers.delete(`live|${id}`); for (const status of ['SCHEDULED', 'LIVE', 'ENDED']) answers.delete(`room|${id}|${status}`); };
