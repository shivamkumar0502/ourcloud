import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { createR2, R2, r2Settings } from './r2.js';

// The list of all storage nodes (id, zone, url)
export const NODES = JSON.parse(fs.readFileSync(new URL('./nodes.json', import.meta.url), 'utf8'));
export const zoneOf = (nodeId) => NODES.find((n) => n.id === nodeId)?.zone;

// Everything a service needs to talk to the storage nodes.
// redis: a connected node-redis client (heartbeats live there)
export function createCluster({ redis, internalToken, settings = r2Settings() }) {
  // With STORAGE=r2 everything new goes to the bucket. What is on the nodes stays readable, and the other way round.
  const r2 = settings.bucket && createR2(settings.bucket);
  const r2Node = r2 && { id: R2, zone: R2, usedBytes: 0, only: settings.mode === 'r2' };

  const nodeUrl = (nodeId) => NODES.find((n) => n.id === nodeId).url;

  // key like "aman-app/vid_1/hls/720p/part_0" → http://localhost:7004/pieces/aman-app/vid_1/hls/720p/part_0
  const pieceUrl = (nodeId, key) => `${nodeUrl(nodeId)}/pieces/${key.split('/').map(encodeURIComponent).join('/')}`;

  // ---------- Which nodes are alive? (Module 9) ----------
  // A node is alive if its heartbeat key exists (refreshed every 3 s, expires after 10 s)
  // and the monitor has not declared it dead.
  async function aliveNodes() {
    const beats = await redis.mGet(NODES.map((n) => `node:${n.id}`));
    const dead = new Set(await redis.sMembers('nodes:dead'));
    const nodes = NODES
      .map((n, i) => (beats[i] && !dead.has(n.id) ? { ...n, ...JSON.parse(beats[i]) } : null))
      .filter(Boolean);
    return r2Node ? [...nodes, r2Node] : nodes;
  }

  const needR2 = () => { if (!r2) throw new Error('This file is in R2, but gateway/.env has no R2_... settings'); return r2; };

  // ---------- Single-node operations ----------
  async function put(nodeId, key, body, size, sha256) {
    if (nodeId === R2) { await needR2().put(key, body, size, sha256); return nodeId; }
    const response = await fetch(pieceUrl(nodeId, key), {
      method: 'PUT',
      body,
      duplex: 'half',
      headers: { 'content-length': String(size), 'x-checksum-sha256': sha256, 'x-internal-token': internalToken },
    });
    const result = await response.json().catch(() => ({}));
    if (response.status !== 201) {
      const error = new Error(result.error || `PUT ${key} on ${nodeId} failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return nodeId;
  }

  // Read a whole file, or a byte range [start, end] (inclusive), into memory
  async function getBuffer(nodeId, key, range) {
    if (nodeId === R2) return needR2().getBuffer(key, range);
    const headers = { 'x-internal-token': internalToken };
    if (range) headers.range = `bytes=${range[0]}-${range[1]}`;
    const response = await fetch(pieceUrl(nodeId, key), { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`GET ${key} on ${nodeId}: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  async function remove(nodeId, key) {
    if (nodeId === R2) return r2 ? r2.remove(key) : false;
    const options = { method: 'DELETE', headers: { 'x-internal-token': internalToken }, signal: AbortSignal.timeout(10000) };
    const response = await fetch(pieceUrl(nodeId, key), options).catch(() => null);
    return response?.status === 204 || response?.status === 404;   // true = the file is not there any more
  }

  // ---------- Replication (Module 8): send the same bytes to several nodes ----------
  // Stream version (for uploads): one incoming stream is copied ("tee") into one stream per node.
  function streamToNodes(nodeIds, key, stream, size, sha256) {
    return nodeIds.map((nodeId) => {
      const copy = new PassThrough();
      copy.on('error', () => {});   // the failed put() below reports it
      stream.pipe(copy);
      // The browser went away in the middle (Pause, lost network): end this copy too,
      // or the storage node would wait for the missing bytes.
      stream.once('close', () => { if (!stream.readableEnded) copy.destroy(new Error('The upload was interrupted')); });
      return put(nodeId, key, copy, size, sha256).catch((error) => {
        // This node failed: stop feeding it, or it would block the other copies
        stream.unpipe(copy);
        copy.resume();
        error.node = nodeId;
        throw error;
      });
    });
  }

  // Buffer version (for files the worker created): same bytes to several nodes
  function bufferToNodes(nodeIds, key, buffer, sha256) {
    return nodeIds.map((nodeId) => put(nodeId, key, buffer, buffer.length, sha256).catch((error) => {
      error.node = nodeId;
      throw error;
    }));
  }

  return { pieceUrl, aliveNodes, put, getBuffer, remove, streamToNodes, bufferToNodes };
}

// Wait until `need` writes succeeded (the write quorum), without waiting for the slowest one.
// Returns { ok: [nodeIds that confirmed so far], errors, all: Promise of every final result }
export function waitForQuorum(writes, need) {
  const all = Promise.allSettled(writes);
  return new Promise((resolve) => {
    const ok = [];
    const errors = [];
    let finished = false;
    const done = () => { if (!finished) { finished = true; resolve({ ok: [...ok], errors: [...errors], all }); } };

    writes.forEach((w) => w.then(
      (nodeId) => { ok.push(nodeId); if (ok.length >= need) done(); },
      (error) => { errors.push(error); if (errors.length > writes.length - need) done(); },
    ));
    if (writes.length === 0) done();
  });
}