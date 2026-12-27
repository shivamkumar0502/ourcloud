// npm run stop: stops every ourcloud service, also ones started in forgotten terminals.
// MongoDB, Redis and Kafka are not touched.
import { findRunning } from './running.js';

const kill = (pid, signal) => { try { process.kill(pid, signal); } catch { /* already gone */ } };

const found = findRunning();
if (!found.length) {
  console.log('Nothing is running.');
} else {
  console.log(`Stopping: ${[...new Set(found.map((p) => p.service))].join(', ')}`);
  found.sort((a, b) => Number(b.service === 'npm start') - Number(a.service === 'npm start'));   // first, or it would restart the others
  found.forEach((p) => kill(p.pid, 'SIGTERM'));
  for (let i = 0; i < 16 && findRunning().length; i++) await new Promise((r) => setTimeout(r, 500));
  findRunning().forEach((p) => kill(p.pid, 'SIGKILL'));
  console.log('Stopped.');
}
