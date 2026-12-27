import crypto from 'node:crypto';
import { decode } from './erasure.js';
import { EC_DATA } from './settings.js';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Reads stored bytes, checks their fingerprint, and works around broken nodes.
export function createReader({ cluster, requestCheck }) {
  // ---------- Read from a REPLICATED blob (Module 8) ----------
  // Try the copies in random order (spreads the load). Check every answer's fingerprint (Module 11).
  async function readReplica(blob, range, expectedSha) {
    const alive = new Set((await cluster.aliveNodes()).map((n) => n.id));
    const holders = blob.nodes.filter((id) => alive.has(id)).sort(() => Math.random() - 0.5);

    for (const node of holders) {
      try {
        const bytes = await cluster.getBuffer(node, blob.key, range);
        if (sha256(bytes) === expectedSha) return bytes;
        console.log(`Bit rot! ${blob.key} on ${node} does not match its fingerprint`);
      } catch { /* node unreachable: try the next copy */ }
      await requestCheck(blob.key);
    }
    throw new Error('No healthy copy is reachable');
  }

  // ---------- Read ONE segment from an ERASURE-CODED part (Module 10) ----------
  async function readEcSegment(blob, seg) {
    const alive = new Set((await cluster.aliveNodes()).map((n) => n.id));
    const range = [seg.offset, seg.offset + seg.length - 1];
    const own = blob.pieces[seg.piece];

    // Normal read: the segment sits inside ONE data piece → one node, no calculation
    if (own.node && alive.has(own.node)) {
      try {
        const bytes = await cluster.getBuffer(own.node, `${blob.key}/p${seg.piece}`, range);
        if (sha256(bytes) === seg.sha256) return bytes;
        console.log(`Bit rot! ${blob.key}/p${seg.piece} on ${own.node}`);
      } catch { /* fall through to a degraded read */ }
    }
    await requestCheck(blob.key);

    // Degraded read: the SAME byte range from 5 other pieces → rebuild just this segment
    console.log(`Degraded read: ${blob.key} ${seg.name} (piece ${seg.piece} unavailable)`);
    const others = blob.pieces.filter((p) => p.index !== seg.piece && p.node && alive.has(p.node));
    const available = new Map();
    await Promise.all(others.map(async (p) => {
      try { available.set(p.index, await cluster.getBuffer(p.node, `${blob.key}/p${p.index}`, range)); } catch {}
    }));
    if (available.size < EC_DATA) throw new Error(`Only ${available.size} pieces reachable, need ${EC_DATA}`);

    const bytes = decode(available, EC_DATA)[seg.piece];
    if (sha256(bytes) !== seg.sha256) throw new Error('Rebuilt segment failed its fingerprint check');
    return bytes;
  }

  const readSegment = (blob, seg) => (blob.scheme === 'ec'
    ? readEcSegment(blob, seg)
    : readReplica(blob, [seg.offset, seg.offset + seg.length - 1], seg.sha256));

  return { readReplica, readSegment };
}
