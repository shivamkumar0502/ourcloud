// AWS Signature Version 4: how every S3 program proves that it has the secret, without sending it.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { safeEqual } from '../crypto.js';
import { FileError } from '../buckets.js';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data, encoding) => crypto.createHmac('sha256', key).update(data).digest(encoding);
const EMPTY = sha256('');
const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const time = (text) => { const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(text ?? ''); return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) : NaN; };
const denied = (code, message) => new FileError(403, code, message);

export const isPresigned = (url) => url.searchParams.has('X-Amz-Signature');

// → { accessKey, check(secret) }   check throws when the signature is wrong, else gives what the body needs
export function readSignature(req, url, now = Date.now()) {
  let credential;
  let signedHeaders;
  let signature;
  let date;
  const query = isPresigned(url);
  if (query) {
    const p = url.searchParams;
    if (p.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') throw denied('AccessDenied', 'Only signature version 4 is supported');
    [credential, signedHeaders, signature, date] = ['X-Amz-Credential', 'X-Amz-SignedHeaders', 'X-Amz-Signature', 'X-Amz-Date'].map((k) => p.get(k) ?? '');
    const seconds = Number(p.get('X-Amz-Expires'));
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 604_800) throw denied('AuthorizationQueryParametersError', 'X-Amz-Expires must be between 1 second and 7 days');
    if (!(now <= time(date) + seconds * 1000)) throw denied('AccessDenied', 'This link has expired');
    if (time(date) > now + 15 * 60_000) throw denied('AccessDenied', 'This link is not valid yet');
  } else {
    const m = /^AWS4-HMAC-SHA256\s+Credential=([^,\s]+),\s*SignedHeaders=([^,\s]+),\s*Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
    if (!m) throw denied('AccessDenied', 'This needs an API key. Only signature version 4 is supported');
    [, credential, signedHeaders, signature] = m;
    date = req.headers['x-amz-date'];
    if (!(Math.abs(now - time(date)) <= 15 * 60_000)) throw denied('RequestTimeTooSkewed', 'The clock of this computer is wrong');
  }
  const [accessKey, day, region, service, end] = credential.split('/');
  if (service !== 's3' || end !== 'aws4_request' || !date.startsWith(day) || day.length !== 8) throw denied('AuthorizationHeaderMalformed', 'The credential is not valid');
  const names = signedHeaders.split(';');
  if (!names.includes('host')) throw denied('AccessDenied', 'The host header must be signed');
  // A signed request must not get extra x-amz- headers on the way. x-amz-content-sha256 decides how we read the body.
  if (Object.keys(req.headers).some((h) => h.startsWith('x-amz-') && !names.includes(h) && !(query && h === 'x-amz-content-sha256'))) throw denied('AccessDenied', 'Every x-amz- header must be signed');

  const bodyHash = query ? 'UNSIGNED-PAYLOAD' : req.headers['x-amz-content-sha256'] ?? '';
  const pairs = [...url.searchParams].filter(([k]) => k !== 'X-Amz-Signature').map(([k, v]) => [encode(k), encode(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const canonical = [
    req.method,
    url.pathname.split('/').map((s) => encode(decodeURIComponent(s))).join('/'),
    pairs.map((p) => p.join('=')).join('&'),
    ...names.map((h) => `${h}:${String(req.headers[h] ?? '').trim().replace(/\s+/g, ' ')}`), '',
    signedHeaders, bodyHash,
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const text = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');

  return {
    accessKey,
    check(secret) {
      const key = ['aws4_request', 's3', region, day].reduceRight((k, part) => hmac(k, part), Buffer.from(`AWS4${secret}`));
      if (!safeEqual(hmac(key, text, 'hex'), signature)) throw denied('SignatureDoesNotMatch', 'The signature is wrong. Check the secret, and that the address reaches us unchanged');
      return { key, scope, date, signature, bodyHash };
    },
  };
}

// ---------- The body ----------
// → { stream, expected: { size, sha256, md5 } }
export function bodyOf(req, { key, scope, date, signature, bodyHash }) {
  const md5 = req.headers['content-md5'];
  if (!bodyHash.startsWith('STREAMING-')) {
    const hash = /^[0-9a-f]{64}$/.test(bodyHash) ? bodyHash : undefined;
    if (!hash && bodyHash !== 'UNSIGNED-PAYLOAD') throw new FileError(400, 'InvalidArgument', 'x-amz-content-sha256 is not valid');
    const size = req.headers['content-length'] === undefined ? NaN : Number(req.headers['content-length']);
    return { stream: checked(req, req.headers['x-amz-checksum-crc32']), expected: { size, sha256: hash, md5 } };
  }
  const signed = bodyHash.startsWith('STREAMING-AWS4-HMAC-SHA256-PAYLOAD');
  if (!signed && bodyHash !== 'STREAMING-UNSIGNED-PAYLOAD-TRAILER') throw new FileError(501, 'NotImplemented', 'This way of sending is not supported');
  const signing = signed && { key, scope, date, previous: signature };
  return { stream: unpack(req, signing, bodyHash.endsWith('-TRAILER')), expected: { size: Number(req.headers['x-amz-decoded-content-length'] ?? NaN), md5 } };
}

async function* checked(stream, crc) {
  let sum = 0;
  for await (const bytes of stream) { if (crc) sum = zlib.crc32(bytes, sum); yield bytes; }
  if (crc) compareCrc(sum, crc);
}
function compareCrc(sum, expected) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(sum >>> 0);
  if (b.toString('base64') !== expected) throw new FileError(400, 'BadDigest', 'The file was damaged on the way (CRC32)');
}

// "aws-chunked": <hex length>;chunk-signature=<sig>\r\n<bytes>\r\n ... 0\r\n<trailers>\r\n
const MAX_CHUNK = 16 * 1024 * 1024;
export async function* unpack(stream, signing, trailer) {
  const bad = () => new FileError(400, 'IncompleteBody', 'The body is not complete');
  const input = stream[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0);
  const more = async () => { const { value, done } = await input.next(); if (done) return false; buffer = buffer.length ? Buffer.concat([buffer, value]) : value; return true; };
  const line = async () => {
    let at;
    while ((at = buffer.indexOf('\r\n')) < 0) if (buffer.length > 8192 || !await more()) throw bad();
    const text = buffer.subarray(0, at).toString();
    buffer = buffer.subarray(at + 2);
    return text;
  };
  const take = async (length) => {
    const parts = [];
    let got = 0;
    while (got < length) {
      if (!buffer.length && !await more()) throw bad();
      const piece = buffer.subarray(0, length - got);
      parts.push(piece);
      got += piece.length;
      buffer = buffer.subarray(piece.length);
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  };
  const verify = (kind, middle, given) => {
    const text = [kind, signing.date, signing.scope, signing.previous, ...middle].join('\n');
    const good = hmac(signing.key, text, 'hex');
    if (!safeEqual(good, given ?? '')) throw denied('SignatureDoesNotMatch', 'A part of the file has a wrong signature');
    signing.previous = good;
  };

  let crc = 0;
  for (;;) {
    const m = /^([0-9a-fA-F]{1,8})(?:;chunk-signature=([0-9a-f]{64}))?$/.exec(await line());
    const length = m ? parseInt(m[1], 16) : NaN;
    if (!(length <= MAX_CHUNK)) throw bad();
    const bytes = length ? await take(length) : Buffer.alloc(0);
    if (signing) verify('AWS4-HMAC-SHA256-PAYLOAD', [EMPTY, sha256(bytes)], m[2]);
    if (!length) break;
    if (await line() !== '') throw bad();
    crc = zlib.crc32(bytes, crc);
    yield bytes;
  }
  const trailers = {};
  let signedText = '';
  let trailerSignature;
  for (;;) {
    if (!buffer.length && !await more()) break;
    const text = await line();
    if (!text) break;
    const [name, ...rest] = text.split(':');
    const value = rest.join(':').trim();
    if (name.toLowerCase() === 'x-amz-trailer-signature') { trailerSignature = value; continue; }
    trailers[name.toLowerCase()] = value;
    signedText += `${name.toLowerCase()}:${value}\n`;
  }
  if (signing && trailer) verify('AWS4-HMAC-SHA256-TRAILER', [sha256(signedText)], trailerSignature);
  if (trailers['x-amz-checksum-crc32']) compareCrc(crc, trailers['x-amz-checksum-crc32']);
}
