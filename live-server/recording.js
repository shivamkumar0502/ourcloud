import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Blob, Video } from './db.js';
import { cluster } from './cluster.js';
import { waitForQuorum } from '../shared/cluster.js';
import { copiesNeeded, pickReplicaNodes } from '../shared/placement.js';
import { QUALITIES, segmentsOf } from './media.js';

const CHUNK = 10 * 1024 * 1024;

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let words = '';
    child.stderr.on('data', (d) => { words = (words + d).slice(-500); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg: ${words}`))));
  });
}

// All takes in one file, without encoding again. → the file, or null if nothing was sent
export async function joinTakes(dir) {
  const quality = QUALITIES[0].name;
  const segments = await segmentsOf(dir, quality);
  if (segments.reduce((sum, s) => sum + s.seconds, 0) < 5) return null;           // less than 5 seconds: a wrong click
  const list = [];
  for (const take of new Set(segments.map((s) => s.take))) {
    const file = path.join(dir, `take${take}.ts`);
    await fs.rm(file, { force: true });
    for (const s of segments.filter((x) => x.take === take)) await pipeline(createReadStream(path.join(dir, quality, s.name)), createWriteStream(file, { flags: 'a' }));
    list.push(`file 'take${take}.ts'`);
  }
  await fs.writeFile(path.join(dir, 'list.txt'), list.join('\n'));
  const out = path.join(dir, 'recording.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-c', 'copy', out]);
  for (const take of list) await fs.rm(path.join(dir, take.slice(6, -1)));
  return out;
}

// The recording becomes an ordinary video with the SAME id as the class: every link to the class now plays it.
// Safe to repeat after a crash.
export async function saveRecording(live, file, publish, requestCheck) {
  const { cloudName, publicId } = live;
  const { size } = await fs.stat(file);
  const totalChunks = Math.ceil(size / CHUNK);
  const old = await Video.findOne({ cloudName, publicId }).lean();
  if (old && old.status !== 'UPLOADING') return;
  if (!old) {
    await Video.create({ cloudName, publicId, title: live.title, visibility: live.visibility, totalSize: size, chunkSize: CHUNK, totalChunks, uploadTokenHash: crypto.randomBytes(32).toString('hex'), lastActivityAt: new Date() });
  }
  const chunks = [];
  const handle = await fs.open(file);
  try {
    for (let n = 0; n < totalChunks; n++) {
      const buffer = Buffer.alloc(Math.min(CHUNK, size - n * CHUNK));
      await handle.read(buffer, 0, buffer.length, n * CHUNK);
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const key = `${cloudName}/${publicId}/chunk_${n}`;
      const targets = pickReplicaNodes(await cluster.aliveNodes());
      const { quorum, all: copies } = copiesNeeded(targets);
      const { ok, all } = await waitForQuorum(cluster.bufferToNodes(targets.map((t) => t.id), key, buffer, sha256), quorum);
      if (ok.length < quorum) throw new Error('Not enough storage nodes');
      await Blob.updateOne({ key }, { $set: { cloudName, publicId, kind: 'chunk', scheme: 'replica', size: buffer.length, sha256, nodes: ok } }, { upsert: true });
      const late = (await all).filter((r) => r.status === 'fulfilled').map((r) => r.value);
      await Blob.updateOne({ key }, { $addToSet: { nodes: { $each: late } } });
      if (late.length < copies) await requestCheck(key);
      chunks.push({ n, size: buffer.length, sha256 });
      await Video.updateOne({ cloudName, publicId }, { lastActivityAt: new Date() });
    }
  } finally { await handle.close(); }
  await Video.updateOne({ cloudName, publicId, status: 'UPLOADING' }, { status: 'UPLOADED', chunks, totalSize: size, totalChunks });
  await publish('video.uploaded', publicId, { cloudName, publicId });     // if this fails, the Gateway queues it after 5 minutes
}
