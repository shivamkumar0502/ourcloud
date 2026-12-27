// Needs ffmpeg. No database, no internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../ffmpeg.js';
import { isSpeech, lengthOf, splitSound } from '../subtitles.js';

test('a long lecture is cut into pieces, and the times stay right', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sound-test-'));
  try {
    const all = path.join(dir, 'all.ts');
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3000', '-c:a', 'aac', '-b:a', '32k', all]);   // 50 minutes
    const files = await splitSound(all, dir);
    assert.equal(files.length, 3);
    let total = 0;
    for (const file of files) {
      total += await lengthOf(file);
      assert.ok((await fs.stat(file)).size < 25 * 1024 * 1024);
    }
    assert.ok(Math.abs(total - 3000) < 0.5, `${total} seconds`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('sentences invented in silence are dropped', () => {
  assert.equal(isSpeech({ text: 'Thank you.', no_speech_prob: 0.9, avg_logprob: -1.1 }), false);
  assert.equal(isSpeech({ text: 'बल', no_speech_prob: 0.1, avg_logprob: -0.3 }), true);
  assert.equal(Boolean(isSpeech({ text: '  ' })), false);
});
