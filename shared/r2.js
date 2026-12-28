// One place for all bytes: a bucket at Cloudflare R2 (or Amazon S3, or anything that speaks S3).
// The rest of the project sees it as ONE storage node called "R2" that never dies: R2 keeps its own copies.
import crypto from 'node:crypto';

export const R2 = 'R2';
const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (key, d) => crypto.createHmac('sha256', key).update(d).digest();
const encode = (t) => encodeURIComponent(t).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function r2Settings(env = process.env) {
  const mode = (env.STORAGE || 'nodes').trim().toLowerCase();
  if (!['nodes', 'r2'].includes(mode)) throw new Error('STORAGE must be "nodes" or "r2"');
  const names = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
  const missing = names.filter((n) => !env[n]?.trim());
  if (mode === 'r2' && missing.length) throw new Error(`STORAGE=r2 also needs ${missing.join(', ')} in gateway/.env`);
  if (missing.length) return { mode, bucket: null };
  const [endpoint, name, accessKey, secret] = names.map((n) => env[n].trim());
  // People copy the address WITH the bucket behind it: that is what Cloudflare shows on the bucket's page
  const url = new URL(endpoint);
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '').replace(new RegExp(`/${name}$`), '')}`;
  return { mode, bucket: { base, name, accessKey, secret, region: env.R2_REGION?.trim() || 'auto' } };
}

export function createR2({ base, name, accessKey, secret, region }) {
  async function request(method, key, { body, size, hash = sha256(''), headers = {} } = {}) {
    const url = new URL(`${base}/${name}/${key.split('/').map(encode).join('/')}`);
    const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const day = date.slice(0, 8);
    const all = { ...headers, host: url.host, 'x-amz-content-sha256': hash, 'x-amz-date': date };
    const names = Object.keys(all).sort();
    const canonical = [method, url.pathname, '', ...names.map((h) => `${h}:${all[h]}`), '', names.join(';'), hash].join('\n');
    const scope = `${day}/${region}/s3/aws4_request`;
    const signing = [day, region, 's3', 'aws4_request'].reduce(hmac, `AWS4${secret}`);
    const signature = hmac(signing, ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).toString('hex');
    delete all.host;                                    // fetch sets it itself
    return fetch(url, {
      method, body, duplex: body ? 'half' : undefined, signal: AbortSignal.timeout(method === 'PUT' ? 120_000 : 30_000),
      headers: { ...all, ...(size !== undefined && { 'content-length': String(size) }), authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` },
    });
  }
  const problem = async (response, what) => {
    const code = /<Code>(\w+)<\/Code>/.exec(await response.text().catch(() => ''))?.[1] ?? '';
    return Object.assign(new Error(`R2 ${what}: ${response.status} ${code}`.trim()), { status: response.status, code });
  };
  // Busy, or away for a moment: try again. A stream can only be sent once, so there the uploader tries again.
  async function patiently(work, tries = 4) {
    for (let n = 1; ; n++) {
      try { return await work(); } catch (error) {
        if (n >= tries || (error.status && error.status < 500 && error.status !== 429)) throw error;
        await wait(200 * 2 ** n * (0.5 + Math.random()));
      }
    }
  }

  return {
    // R2 calculates the SHA-256 itself and refuses damaged bytes
    put(key, body, size, hash) {
      const once = async () => {
        const response = await request('PUT', key, { body, size, hash });
        if (!response.ok) {
          const error = await problem(response, `PUT ${key}`);
          if (/SHA256|BadDigest|IncompleteBody/i.test(error.code)) error.status = 400;
          throw error;
        }
        await response.arrayBuffer();
      };
      return Buffer.isBuffer(body) ? patiently(once) : once();
    },
    getBuffer: (key, range) => patiently(async () => {
      if (range && range[1] < range[0]) return Buffer.alloc(0);
      const response = await request('GET', key, { headers: range ? { range: `bytes=${range[0]}-${range[1]}` } : {} });
      if (!response.ok) throw await problem(response, `GET ${key}`);
      return Buffer.from(await response.arrayBuffer());
    }),
    // true = the file is not there any more
    remove: (key) => patiently(async () => {
      const response = await request('DELETE', key);
      if (!response.ok && response.status !== 404) throw await problem(response, `DELETE ${key}`);
      await response.arrayBuffer();
      return true;
    }).catch(() => false),
  };
}

// Writes, reads and deletes one small file. → '' or what the person has to do
export async function checkR2(bucket) {
  const r2 = createR2(bucket);
  const key = `ourcloud-check/${crypto.randomBytes(6).toString('hex')}`;
  const data = Buffer.from('hello');
  try {
    await r2.put(key, data, data.length, sha256(data));
    if (!(await r2.getBuffer(key, [1, 3])).equals(Buffer.from('ell'))) return 'R2 gave back other bytes than we stored.';
    return await r2.remove(key) ? '' : 'The key may write but not delete. Create one with "Object Read & Write".';
  } catch (error) {
    if (error.code === 'NoSuchBucket') return `There is no bucket "${bucket.name}". Create it, or correct R2_BUCKET.`;
    if (error.code === 'SignatureDoesNotMatch') return 'R2_SECRET_ACCESS_KEY is wrong.';
    if (error.code === 'InvalidAccessKeyId' || error.status === 401) return 'R2_ACCESS_KEY_ID is wrong, or the key was deleted.';
    if (error.status === 403) return 'The key may not write to this bucket. Create one with "Object Read & Write" for it.';
    if (error.status) return error.message;
    return `${new URL(bucket.base).host} cannot be reached. Check R2_ENDPOINT and your internet. (${error.cause?.code ?? error.message})`;
  }
}
