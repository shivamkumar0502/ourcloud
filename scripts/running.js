// Finds OUR services that are already running, by the folder they run in (macOS and Linux).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
const FOLDERS = ['npm start', 'storage-node', 'gateway', 'processing-worker', 'live-server', 'maintenance', 'dashboard', 'aman-demo'];

function read(command, args) {
  try { return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

function folderOf(pid) {
  if (process.platform === 'linux') {
    try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch { return ''; }
  }
  return read('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']).split('\n').find((line) => line.startsWith('n'))?.slice(1) ?? '';
}

// → [{ pid: 123, service: 'gateway' }, ...]
export function findRunning() {
  const root = fs.realpathSync(ROOT);
  return read('pgrep', ['-f', 'index.js|server.js|start-nodes.js|vite|scripts/start.js']).split('\n').filter(Boolean)
    .filter((pid) => ![process.pid, process.ppid].includes(Number(pid)))
    // Only Node itself: an editor or shell with "index.js" in its command must never be stopped
    .filter((pid) => /(^|\/)node$/.test(read('ps', ['-p', pid, '-o', 'comm=']).trim()))
    .map((pid) => ({ pid: Number(pid), folder: folderOf(pid) }))
    .map(({ pid, folder }) => ({ pid, service: folder === root ? 'npm start' : path.relative(root, folder) }))
    .filter((p) => FOLDERS.includes(p.service));
}
