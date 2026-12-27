// Needs ffmpeg and ffprobe installed. Makes tiny test videos, so nothing to download.
// Run:  npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run, probe, planRenditions, encodeRendition, makeThumbnail } from '../ffmpeg.js';
import { codecsFor } from '../hls.js';

let dir;
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-test-')); });
after(() => fs.rm(dir, { recursive: true, force: true }));

async function makeVideo(name, size, pixels = 'yuv420p') {
  const file = path.join(dir, name);
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=30:duration=1`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', pixels, file]);
  return file;
}

async function encode(file, quality, source) {
  const out = path.join(dir, `${path.basename(file)}-${quality.name}`);
  await fs.mkdir(out);
  await encodeRendition(file, out, quality, source);
  return out;
}

test('a small video with an odd height can be encoded', async () => {
  const file = await makeVideo('odd.mkv', '300x243', 'yuv444p');
  const source = await probe(file);
  const [quality] = planRenditions(source);
  assert.equal(quality.height, 242);
  const out = await encode(file, quality, source);
  await fs.access(path.join(out, 'seg0.ts'));
});

test('a video just under 720p also gets 480p', () => {
  assert.deepEqual(planRenditions({ height: 718 }).map((q) => q.name), ['360p', '480p']);
});

test('a phone video saved sideways is measured as portrait', async () => {
  const flat = await makeVideo('flat.mp4', '640x360');
  const phone = path.join(dir, 'phone.mp4');
  await run('ffmpeg', ['-y', '-display_rotation', '90', '-i', flat, '-c', 'copy', phone]);
  const source = await probe(phone);
  assert.deepEqual([source.width, source.height], [360, 640]);
});

test('the playlist gets the real H.264 level', async () => {
  const file = await makeVideo('hd.mp4', '1920x1080');
  const source = await probe(file);
  const out = await encode(file, planRenditions(source).at(-1), source);
  assert.equal(await codecsFor(out, false), 'avc1.4d4028');   // 28 hex = level 4.0
});

test('the thumbnail skips a black intro', async () => {
  const file = path.join(dir, 'intro.mp4');
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=30:d=2', '-f', 'lavfi', '-i', 'color=white:s=640x360:r=30:d=20',
    '-filter_complex', 'concat=n=2', '-preset', 'ultrafast', file]);
  const image = path.join(dir, 'thumb.jpg');
  await makeThumbnail(file, image, await probe(file));
  const raw = path.join(dir, 'thumb.gray');
  await run('ffmpeg', ['-y', '-i', image, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', raw]);
  assert.ok((await fs.readFile(raw))[0] > 200, 'the picture should be white, not black');
});

test('errors shown to people never contain server paths', async () => {
  const file = path.join(dir, 'broken.mp4');
  await fs.writeFile(file, 'not a video');
  await assert.rejects(probe(file), { message: 'This file is damaged or is not a video' });
});
