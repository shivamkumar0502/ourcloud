// npm start: runs the whole project in ONE terminal. Ctrl+C stops everything.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { ROOT, findRunning } from './running.js';
import { checkR2, r2Settings } from '../shared/r2.js';

const SERVICES = [
  { name: 'nodes', folder: 'storage-node', args: ['start-nodes.js'] },
  { name: 'gateway', folder: 'gateway', args: ['--env-file=.env', 'index.js'] },
  { name: 'worker', folder: 'processing-worker', args: ['--env-file=.env', 'index.js'] },
  { name: 'live', folder: 'live-server', args: ['--env-file=../gateway/.env', 'index.js'] },   // no .env of its own
  { name: 'maintenance', folder: 'maintenance', args: ['--env-file=.env', 'index.js'] },
  { name: 'dashboard', folder: 'dashboard', args: ['node_modules/vite/bin/vite.js', '--strictPort'] },
];
const say = (name, text) => console.log(`${name.padEnd(12)}| ${text}`);
const giveUp = (text) => { console.error(`\n${text}\n`); process.exit(1); };

// ---------- 1. Is everything ready? ----------
const running = findRunning();
if (running.length) {
  giveUp(`Already running: ${[...new Set(running.map((p) => p.service))].join(', ')}\nRun "npm run stop" first, then "npm start".`);
}
for (const s of SERVICES) {
  const dir = path.join(ROOT, s.folder);
  // New code can need new packages (after git pull): install them instead of failing later
  const { dependencies = {}, devDependencies = {} } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const missing = Object.keys({ ...dependencies, ...devDependencies })
    .filter((name) => !fs.existsSync(path.join(dir, 'node_modules', name)));
  if (missing.length) {
    console.log(`${s.folder}: installing ${missing.join(', ')}`);
    const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
    if (result.status !== 0) giveUp(`Could not install the packages. Check your internet, then run:  npm install --prefix ${s.folder}`);
  }
  if (!['dashboard', 'live-server'].includes(s.folder) && !fs.existsSync(path.join(dir, '.env'))) giveUp(`${s.folder}/.env is missing.`);
}

const canConnect = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  const done = (ok) => { socket.destroy(); resolve(ok); };
  socket.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false));
});

const env = parseEnv(fs.readFileSync(path.join(ROOT, 'gateway/.env'), 'utf8'));
const needed = [['Redis', env.REDIS_URL, 6379], ['Kafka', env.KAFKA_BROKER && `kafka://${env.KAFKA_BROKER}`, 9092]];
if (env.MONGO_URL?.startsWith('mongodb://')) needed.push(['MongoDB', env.MONGO_URL.replace(/,[^/]*/, ''), 27017]);   // not Atlas (mongodb+srv)
for (const [name, address, defaultPort] of needed) {
  if (!address) giveUp(`gateway/.env has no address for ${name}.`);
  const url = new URL(address);
  const port = Number(url.port) || defaultPort;
  if (!await canConnect(url.hostname, port)) giveUp(`${name} is not running (${url.hostname}:${port}). Start it, then run "npm start" again.`);
}

// Where do the files go? The settings are in gateway/.env only, and every service gets them from here.
const storageEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name === 'STORAGE' || name.startsWith('R2_')));
let settings;
try { settings = r2Settings(env); } catch (error) { giveUp(error.message); }
if (settings.bucket) {
  const problem = await checkR2(settings.bucket);
  if (problem && settings.mode === 'r2') giveUp(`R2 does not work yet.\n${problem}`);
  if (problem) say('ourcloud', `R2 is not used and does not work: ${problem}`);
}
if (settings.mode === 'r2') {
  say('ourcloud', `new files go to R2, bucket "${settings.bucket.name}"`);
  // The nodes are only needed for files from before
  const old = path.join(ROOT, 'storage-node/data');
  const empty = !fs.existsSync(old) || !fs.readdirSync(old).some((n) => { const files = path.join(old, n, 'files'); return fs.existsSync(files) && fs.readdirSync(files).length; });
  if (empty) for (const name of ['nodes', 'maintenance']) SERVICES.splice(SERVICES.findIndex((s) => s.name === name), 1);
}

// ---------- 2. Start everything; restart whatever crashes ----------
const children = new Map();
let stopping = false;

function start(service) {
  const child = spawn(process.execPath, service.args, { cwd: path.join(ROOT, service.folder), env: { ...process.env, ...storageEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.set(service.name, child);
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream.setEncoding('utf8').on('data', (data) => {
      const lines = (rest + data).split('\n');
      rest = lines.pop();
      lines.filter((line) => line.trim()).forEach((line) => say(service.name, line));
    });
  }
  child.once('exit', (code) => {
    children.delete(service.name);
    if (stopping) return;
    say(service.name, `stopped (exit ${code}). Starting it again in 3 seconds...`);
    setTimeout(() => { if (!stopping) start(service); }, 3000);
  });
}
SERVICES.forEach(start);
say('ourcloud', 'open http://localhost:5173   (Ctrl+C stops everything)');

// ---------- 3. Stop everything together ----------
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping...');
  children.forEach((child) => child.kill('SIGTERM'));
  for (let i = 0; i < 40 && children.size; i++) await new Promise((r) => setTimeout(r, 200));
  children.forEach((child) => child.kill('SIGKILL'));
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
