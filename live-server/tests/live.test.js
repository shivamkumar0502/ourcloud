// Needs ffmpeg. No database, no internet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { livePlaylist, segmentsOf } from '../media.js';
import { Takes } from '../takes.js';
import { joinTakes } from '../recording.js';

const ID = 'live_0123456789ab';
let dir;
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'live-test-')); });
after(() => fs.rm(dir, { recursive: true, force: true }));
const seconds = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));
const webm = async (name, size, length) => {
  const file = path.join(dir, name);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=15:duration=${length}`, '-f', 'lavfi', '-i', `sine=duration=${length}`, '-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus', file]);
  return fs.readFile(file);
};

test('two takes of different size become one class and one recording', async () => {
  const takes = new Takes({ workDir: dir, log: () => {} });
  for (const [token, bytes] of [['first-take', await webm('a.webm', '800x600', 7)], ['second-take', await webm('b.webm', '320x480', 5)]]) {
    await takes.start(ID, { token, source: 'browser' });
    const half = bytes.length >> 1;
    assert.equal(await takes.write(ID, token, 0, bytes.subarray(0, half)), 'ok');
    assert.equal(await takes.write(ID, token, 0, bytes.subarray(0, half)), 'ok');            // the same piece again: ignored
    assert.equal(await takes.write(ID, token, 2, bytes.subarray(half)), 'restart');          // one is missing
    assert.equal(await takes.write(ID, 'another-one', 1, bytes.subarray(half)), 'restart');
    assert.equal(await takes.write(ID, token, 1, bytes.subarray(half)), 'ok');
  }
  await takes.stop(ID);
  const segments = await segmentsOf(takes.dir(ID), '360p');
  assert.deepEqual([...new Set(segments.map((s) => s.take))], [1, 2]);
  assert.equal(livePlaylist(segments).match(/#EXT-X-DISCONTINUITY\n/g).length, 1);
  const file = await joinTakes(takes.dir(ID));
  assert.ok(Math.abs(seconds(file) - 12) < 0.7, `${seconds(file)} seconds`);
});

test('old segments leave the playlist, and the numbers go on', () => {
  const segments = Array.from({ length: 200 }, (_, i) => ({ take: i < 20 ? 1 : i < 120 ? 2 : 3, name: `s${i}.ts`, seconds: 2 }));
  const text = livePlaylist(segments);
  assert.match(text, /MEDIA-SEQUENCE:50\n/);
  assert.match(text, /DISCONTINUITY-SEQUENCE:1\n/);
  assert.equal(text.match(/#EXT-X-DISCONTINUITY\n/g).length, 1);
  assert.equal(text.match(/\.ts/g).length, 150);
  // Exactly at the border: the jump has just left
  assert.match(livePlaylist(segments.slice(0, 170)), /MEDIA-SEQUENCE:20\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXTINF/);
});

test('a class without a stream has no recording', async () => {
  assert.equal(await joinTakes(path.join(dir, 'nothing')), null);
});
