import fs from 'node:fs/promises';
import path from 'node:path';
import { Kafka } from 'kafkajs';
import { connectDb, Video, Blob, Webhook, WebhookDelivery } from './db.js';
import { subtitlesEnabled, writeSubtitles } from './subtitles.js';
import { createEvents } from '../shared/events.js';
import { cluster, redis } from './cluster.js';
import { VideoError, probe, planRenditions, encodeRendition, makeThumbnail } from './ffmpeg.js';
import { measureRendition, codecsFor, buildMasterPlaylist } from './hls.js';
import { downloadOriginal, storeFile, storePart, deleteChunks } from './storage.js';
import { purgeVideo } from '../shared/purge.js';
import { SEGMENTS_PER_PART } from '../shared/settings.js';

// One folder per process, so two workers can never delete each other's files
const WORK_DIR = path.resolve(process.env.WORK_DIR || './work', String(process.pid));
const WORKER_ID = process.env.WORKER_ID || 'worker-1';
const PART_SCHEME = process.env.PART_SCHEME || 'ec';   // "replica" (Module 8) or "ec" (Module 10)
const log = (msg) => console.log(`[${WORKER_ID}] ${msg}`);

const kafka = new Kafka({ clientId: WORKER_ID, brokers: [process.env.KAFKA_BROKER] });
const producer = kafka.producer();

// "Please check and repair this blob" (sent when a write didn't reach every node)
async function requestCheck(key) {
  const first = await redis.set(`check:${key}`, '1', { NX: true, EX: 60 }).catch(() => null);
  if (first) await producer.send({ topic: 'blob.check', messages: [{ key, value: JSON.stringify({ key }) }] }).catch(() => {});
}

const queueEvent = createEvents({ Webhook, WebhookDelivery });
let stopping = false;   // true after Ctrl+C

const segmentNumber = (file) => Number(file.match(/\d+/)[0]);

// Did somebody delete the video while we were working? Then also delete what we already stored.
async function wasDeleted(video) {
  if (await Video.exists({ _id: video._id, status: { $ne: 'DELETING' } })) return false;
  log(`${video.publicId}: deleted by its owner, stopping`);
  await purgeVideo({ Blob, cluster, cloudName: video.cloudName, publicId: video.publicId });
  return true;
}

// ---------- The whole job for ONE video ----------
async function processVideo({ cloudName, publicId }) {
  // 1. CLAIM: UPLOADED (normal) or PROCESSING (a crashed worker's job). READY → skip.
  const video = await Video.findOneAndUpdate(
    { cloudName, publicId, status: { $in: ['UPLOADED', 'PROCESSING'] } },
    { status: 'PROCESSING', error: null },
    { new: true },
  );
  if (!video) return log(`skip ${publicId}: already READY or unknown`);

  const workDir = path.join(WORK_DIR, cloudName, publicId);
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });

  try {
    // 2. Download the original (from any healthy copy of each chunk)
    const original = path.join(workDir, 'original');
    log(`${publicId}: downloading ${video.totalChunks} chunks`);
    await downloadOriginal(video, original);

    // 3. Probe + plan
    const source = await probe(original);
    const plan = planRenditions(source);
    log(`${publicId}: ${source.width}x${source.height}, ${source.duration.toFixed(1)} s → ${plan.map((q) => q.name).join(', ')}`);

    // 4. Encode each quality, then store its segments as PARTS
    const renditions = [];
    for (const quality of plan) {
      if (await wasDeleted(video)) return;
      const dir = path.join(workDir, 'hls', quality.name);
      await fs.mkdir(dir, { recursive: true });
      await encodeRendition(original, dir, quality, source);
      const measured = await measureRendition(dir);

      const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.ts'))
        .sort((a, b) => segmentNumber(a) - segmentNumber(b));             // seg0, seg1, ... seg10 (not seg1, seg10)
      for (let start = 0; start < files.length; start += SEGMENTS_PER_PART) {
        const group = files.slice(start, start + SEGMENTS_PER_PART);
        const segments = await Promise.all(group.map(async (name) => ({ name, data: await fs.readFile(path.join(dir, name)) })));
        await storePart(video, quality.name, start / SEGMENTS_PER_PART, segments, PART_SCHEME, requestCheck);
      }
      await storeFile(video, `hls/${quality.name}/index.m3u8`, await fs.readFile(path.join(dir, 'index.m3u8')), requestCheck);

      renditions.push({
        name: quality.name,
        width: Math.round((source.width * quality.height) / source.height / 2) * 2,
        height: quality.height,
        codecs: await codecsFor(dir, source.hasAudio),
        ...measured,
      });
      log(`${publicId}: ${quality.name} stored (${measured.segments} segments, ${PART_SCHEME})`);
    }

    // 5. Thumbnail, then the master playlist LAST
    await makeThumbnail(original, path.join(workDir, 'thumb.jpg'), source);
    await storeFile(video, 'thumb.jpg', await fs.readFile(path.join(workDir, 'thumb.jpg')), requestCheck);
    await storeFile(video, 'hls/master.m3u8', Buffer.from(buildMasterPlaylist(renditions)), requestCheck);

    // 6. READY (only if no other worker finished it first)
    const result = await Video.updateOne(
      { _id: video._id, status: 'PROCESSING' },
      { status: 'READY', source, renditions, readyAt: new Date() },
    );
    if (result.modifiedCount === 0 && await wasDeleted(video)) return;
    if (result.modifiedCount === 0) return log(`${publicId}: another worker already finished it`);
    log(`${publicId}: READY`);
    await queueEvent(cloudName, 'video.ready', { publicId, title: video.title, duration: source.duration, qualities: renditions.map((r) => r.name) });

    // 7. Delete the original chunks, on every node
    await deleteChunks(video);
  } catch (error) {
    // Stopped in the middle: the video is fine. Don't mark it FAILED, the next worker does it again.
    if (stopping) throw error;
    log(`${publicId}: FAILED: ${error.message}`);
    const message = error instanceof VideoError ? error.message : 'Something went wrong on our side. Please upload it again';
    const failed = await Video.updateOne({ _id: video._id, status: 'PROCESSING' }, { status: 'FAILED', error: message });
    if (failed.modifiedCount) await queueEvent(cloudName, 'video.failed', { publicId, title: video.title, error: message });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

// Say goodbye to Kafka. Without this, Kafka waits up to 60 seconds for the old worker
// before it gives any video to the next one.
async function stop() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 5000);
  await Promise.all([consumer?.disconnect().catch(() => {}), subtitleConsumer?.disconnect().catch(() => {})]);
  await fs.rm(WORK_DIR, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
let consumer;
let subtitleConsumer;
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

// ---------- Start ----------
await connectDb();
await redis.connect();
await producer.connect();

consumer = kafka.consumer({ groupId: 'processing-workers', sessionTimeout: 60000 });
await consumer.connect();
await consumer.subscribe({ topic: 'video.uploaded', fromBeginning: true });
log(`waiting for videos... (parts stored as: ${PART_SCHEME})`);

await consumer.run({
  eachMessage: async ({ message, heartbeat }) => {
    const job = JSON.parse(message.value.toString());
    const keepAlive = setInterval(() => heartbeat().catch(() => {}), 5000);
    try {
      await processVideo(job);
    } finally {
      clearInterval(keepAlive);
    }
  },
});

// ---------- Subtitles: their own queue, so they never hold up a new video ----------
if (subtitlesEnabled()) {
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({ topics: [{ topic: 'video.subtitles', numPartitions: 3 }] });
  await admin.disconnect();
  subtitleConsumer = kafka.consumer({ groupId: 'subtitle-workers', sessionTimeout: 60000 });
  await subtitleConsumer.connect();
  await subtitleConsumer.subscribe({ topic: 'video.subtitles', fromBeginning: true });
  await subtitleConsumer.run({
    eachMessage: async ({ message, heartbeat }) => {
      const keepAlive = setInterval(() => heartbeat().catch(() => {}), 5000);
      try {
        await writeSubtitles(JSON.parse(message.value.toString()), { workDir: WORK_DIR, log, requestCheck, queueEvent, isStopping: () => stopping });
      } finally {
        clearInterval(keepAlive);
      }
    },
  });
  // The dashboard offers AI subtitles only while a worker can write them
  const here = () => redis.set('worker:subtitles', '1', { EX: 90 }).catch(() => {});
  await here();
  setInterval(here, 30_000);
  log('AI subtitles are on');
}
