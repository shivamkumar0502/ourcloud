// Run:  npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('the node refuses to start without INTERNAL_TOKEN', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-test-'));
  const env = { ...process.env, NODE_ID: 'T1', ZONE: 'A', PORT: '0', DATA_DIR: dir };
  delete env.INTERNAL_TOKEN;
  const result = spawnSync(process.execPath, ['index.js'], {
    cwd: path.join(import.meta.dirname, '..'), env, timeout: 5000, encoding: 'utf8',
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /INTERNAL_TOKEN is not set/);
});
