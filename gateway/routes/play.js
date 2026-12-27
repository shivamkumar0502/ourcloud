import express from 'express';
import { Video, Blob } from '../db.js';
import { cluster } from '../cluster.js';
import { checkPlayToken } from '../playToken.js';
import { countBytes, mayStream } from '../usage.js';
import { requestCheck } from '../kafka.js';
import { createReader } from '../../shared/read.js';
import { SEGMENTS_PER_PART } from '../../shared/settings.js';

export const playRouter = express.Router();

const { readReplica, readSegment } = createReader({ cluster, requestCheck });
const M3U8 = 'application/vnd.apple.mpegurl';

// ---------- CORS: players on ANY website may read public videos ----------
playRouter.use('/play', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

// ---------- Which URL means which stored thing? ----------
// Only names our own pipeline creates are allowed (blocks path tricks like ../../).
function resolve(cloud, publicId, file) {
  const base = `${cloud}/${publicId}`;
  if (file === 'master.m3u8') return { kind: 'file', key: `${base}/hls/master.m3u8`, type: M3U8 };
  if (file === 'thumb.jpg') return { kind: 'file', key: `${base}/thumb.jpg`, type: 'image/jpeg' };

  let m = /^(\d{3,4}p)\/index\.m3u8$/.exec(file);
  if (m) return { kind: 'file', key: `${base}/hls/${m[1]}/index.m3u8`, type: M3U8 };

  m = /^(\d{3,4}p)\/seg(\d{1,6})\.ts$/.exec(file);
  if (m) {
    const n = Number(m[2]);
    const part = Math.floor(n / SEGMENTS_PER_PART);           // which part holds this segment
    return { kind: 'segment', key: `${base}/hls/${m[1]}/part_${part}`, name: `seg${n}.ts`, type: 'video/mp2t' };
  }
  return null;
}

// ---------- PUBLIC playback: /play/aman-app/vid_1/master.m3u8, .../720p/seg3.ts ----------
playRouter.get('/play/:cloud/:publicId/*file', async (req, res) => {
  const { cloud, publicId } = req.params;
  // Private videos: /play/<cloud>/<video>/s/<token>/master.m3u8
  const signed = req.params.file[0] === 's';
  const token = signed ? req.params.file[1] : '';
  const target = resolve(cloud, publicId, (signed ? req.params.file.slice(2) : req.params.file).join('/'));
  if (!target) return res.status(404).json({ error: 'Not found' });

  // Only READY videos can be watched (nobody sees half-processed files)
  const video = await Video.findOne({ cloudName: cloud, publicId, status: 'READY' }).select('visibility').lean();
  if (!video) return res.status(404).json({ error: 'Video not found or not ready' });

  const isPrivate = video.visibility === 'private';
  if (isPrivate) {
    const problem = await checkPlayToken(token, cloud, publicId);
    if (problem) return res.status(403).set('Cache-Control', 'no-store').json({ error: problem });
  }

  // Playlists are read once, at the start. Segments are never refused: whoever is watching can finish.
  if (target.type === M3U8 && !(await mayStream(cloud))) {
    return res.status(403).set('Cache-Control', 'no-store').json({ error: 'This account has used all of its streaming for this month' });
  }

  const blob = await Blob.findOne({ key: target.key }).lean();
  if (!blob) return res.status(404).json({ error: 'Not found' });

  let bytes;
  try {
    if (target.kind === 'file') {
      bytes = await readReplica(blob, null, blob.sha256);
    } else {
      const seg = blob.segments.find((s) => s.name === target.name);
      if (!seg) return res.status(404).json({ error: 'Segment not found' });
      bytes = await readSegment(blob, seg);
    }
  } catch (error) {
    return res.status(503).json({ error: error.message });
  }

  res.set({
    'Content-Type': target.type,
    'Content-Length': bytes.length,
    // Segments never change → cache for a year. Playlists → short.
    // "private": the viewer's own browser may keep it, a shared cache (CDN) may not.
    'Cache-Control': `${isPrivate ? 'private' : 'public'}, ${target.type === M3U8 ? 'max-age=60' : 'max-age=31536000, immutable'}`,
  });
  countBytes(cloud, bytes.length);
  res.end(bytes);
});