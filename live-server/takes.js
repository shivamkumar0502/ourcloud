import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ffmpegArgs, QUALITIES, takesIn } from './media.js';

// The running ffmpeg of every class: one per class, on this machine.
export class Takes {
  running = new Map();                     // publicId → { child, token, next, at, source }
  constructor({ workDir, log }) { this.workDir = workDir; this.log = log; }
  dir(id) { return path.join(this.workDir, id); }

  async start(id, { token, input, source }) {
    await this.stop(id);
    const dir = this.dir(id);
    for (const q of QUALITIES) await fs.mkdir(path.join(dir, q.name), { recursive: true });
    const number = ((await takesIn(dir, QUALITIES[0].name)).at(-1) ?? 0) + 1;
    const child = spawn('ffmpeg', ffmpegArgs(input ?? ['-i', 'pipe:0'], dir, number), { stdio: ['pipe', 'ignore', 'pipe'] });
    const take = { child, token, source, number, next: 0, at: Date.now(), busy: false };
    let words = '';
    child.stderr.on('data', (d) => { words = (words + d).slice(-1500); });
    child.stdin.on('error', () => {});     // ffmpeg is gone: "exit" below tells
    child.on('error', (error) => { words = error.message; });
    take.gone = new Promise((resolve) => child.once('close', (code) => {
      if (this.running.get(id) === take) this.running.delete(id);
      if (code && !take.stopping) this.log(`${id}: take ${number} broke off: ${words.trim().split('\n').at(-1)}`);
      resolve();
    }));
    this.running.set(id, take);
    this.log(`${id}: take ${number} from ${source}`);
    return take;
  }

  // One piece of the browser's recording. Pieces must arrive in order, and none may be missing.
  // → 'ok', or 'restart' (the browser begins a new take)
  async write(id, token, seq, bytes) {
    const take = this.running.get(id);
    if (!take || take.token !== token) return 'restart';
    if (seq < take.next) return 'ok';                       // sent twice, because our answer got lost
    if (seq > take.next || take.busy) return 'restart';
    take.busy = true;
    try {
      take.at = Date.now();
      if (!take.child.stdin.write(bytes)) await Promise.race([once(take.child.stdin, 'drain'), take.gone]);
      take.next++;
      return this.running.get(id) === take ? 'ok' : 'restart';
    } finally { take.busy = false; }
  }

  async stop(id) {
    const take = this.running.get(id);
    if (!take) return;
    take.stopping = true;
    if (take.source === 'obs') take.child.kill('SIGINT'); else take.child.stdin.end();
    const timer = setTimeout(() => take.child.kill('SIGKILL'), 8000);
    await take.gone;
    clearTimeout(timer);
  }

  stopAll() { return Promise.all([...this.running.keys()].map((id) => this.stop(id))); }
}
