import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from './api';
import type { StartedUpload, VideoStatus, Visibility } from './api';
import { useAuth } from './auth';

// The upload lives here, ABOVE the pages, so it keeps running while you visit other pages.

const PARALLEL = 3;            // chunks sent at the same time
const RETRIES = 4;             // attempts per chunk before we pause
const SAVED_KEY = 'ourcloud.upload';

export type Phase = 'idle' | 'uploading' | 'paused' | 'processing' | 'ready' | 'failed';

export type UploadState = {
  phase: Phase;
  fileName: string;
  size: number;
  sent: number;                // bytes that reached the Gateway
  speed: number;               // bytes per second
  publicId: string;
  qualities: string[];
  error: string;
  waiting: '' | 'offline' | 'queued';   // why processing is not moving
};

const IDLE: UploadState = { phase: 'idle', fileName: '', size: 0, sent: 0, speed: 0, publicId: '', qualities: [], error: '', waiting: '' };

type Saved = StartedUpload & { fileName: string; fileSize: number };
type Job = Saved & { file: File };
type Status = { status: VideoStatus; missing: number[]; renditions: string[]; error?: string };

export type UploadOptions = { visibility: Visibility; folderId?: string };

type UploadValue = {
  state: UploadState;
  unfinished: Saved | null;    // an upload that a page refresh interrupted
  start: (file: File, options: UploadOptions) => void;
  pause: () => void;
  resume: () => void;
  reset: () => void;
  cancel: () => void;          // stop, and delete what was already sent
};

const UploadContext = createContext<UploadValue | null>(null);

// ---------- Remember the upload, so choosing the same file after a refresh continues it ----------
function loadSaved(cloudName?: string): Saved | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SAVED_KEY) || 'null') as Saved | null;
    return saved && saved.cloudName === cloudName ? saved : null;
  } catch {
    return null;
  }
}
const forget = () => sessionStorage.removeItem(SAVED_KEY);

// ---------- Small helpers ----------
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});

async function sha256Hex(blob: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const uploadUrl = (job: StartedUpload) => `/api/uploads/${job.cloudName}/${job.publicId}`;

async function call<T>(job: StartedUpload, path: string, method: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(uploadUrl(job) + path, { method, signal, headers: { 'X-Upload-Token': job.uploadToken } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, body.error || `Request failed (${res.status})`);
  return body as T;
}

// XMLHttpRequest, because fetch cannot report upload progress
function putChunk(job: Job, n: number, blob: Blob, checksum: string, signal: AbortSignal, onProgress: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Paused'));
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener('abort', abort);
    xhr.open('PUT', `${uploadUrl(job)}/chunks/${n}`);
    xhr.setRequestHeader('X-Upload-Token', job.uploadToken);
    xhr.setRequestHeader('X-Checksum-SHA256', checksum);
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = `Request failed (${xhr.status})`;
      try { message = JSON.parse(xhr.responseText).error || message; } catch { /* not JSON */ }
      reject(new HttpError(xhr.status, message));
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.onabort = () => reject(new Error('Paused'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.send(blob);
  });
}

export function UploadProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [state, setState] = useState<UploadState>(IDLE);
  const [unfinished, setUnfinished] = useState<Saved | null>(() => loadSaved(session?.cloudName));
  const job = useRef<Job | null>(null);
  const controller = useRef<AbortController | null>(null);

  const patch = useCallback((change: Partial<UploadState>) => setState((s) => ({ ...s, ...change })), []);

  // Logged out: stop everything
  useEffect(() => () => controller.current?.abort(), []);

  // Closing the tab in the middle of an upload? Let the browser ask first.
  const unsafeToLeave = state.phase === 'uploading' || state.phase === 'paused';
  useEffect(() => {
    if (!unsafeToLeave) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsafeToLeave]);

  // ---------- After the upload: ask every 2 seconds until the video is ready ----------
  async function waitUntilReady(current: Job, signal: AbortSignal) {
    patch({ phase: 'processing', sent: current.fileSize, speed: 0 });
    forget();
    let failures = 0;
    let queuedSince = 0;
    while (!signal.aborted) {
      let deleted = false;
      const status = await call<Status>(current, '', 'GET', signal).catch((error) => {
        deleted = error instanceof HttpError && error.status === 401;
        return null;                                         // a short outage is fine: ask again
      });
      if (signal.aborted) return;
      if (deleted) { job.current = null; return setState(IDLE); }   // deleted on the Videos page
      if (status?.status === 'READY') return patch({ phase: 'ready', qualities: status.renditions });
      if (status?.status === 'FAILED') return patch({ phase: 'failed', error: status.error || 'Processing failed' });

      // Say so when nothing is happening, instead of showing "processing" forever
      failures = status ? 0 : failures + 1;
      if (status) queuedSince = status.status === 'UPLOADED' ? queuedSince || Date.now() : 0;
      const queuedLong = queuedSince > 0 && Date.now() - queuedSince > 20_000;
      patch({ waiting: failures >= 2 ? 'offline' : queuedLong ? 'queued' : '' });
      await wait(failures ? 5000 : 2000, signal);
    }
  }

  // ---------- Send the chunks the Gateway does not have yet ----------
  async function sendChunks(current: Job, missing: number[], signal: AbortSignal, stop: () => void) {
    const sizeOf = (n: number) => Math.min(current.chunkSize, current.fileSize - n * current.chunkSize);
    const before = current.fileSize - missing.reduce((sum, n) => sum + sizeOf(n), 0);   // already there
    const progress = new Map<number, number>();
    const startedAt = Date.now();
    const report = () => {
      if (signal.aborted) return;
      let now = 0;
      progress.forEach((bytes) => { now += bytes; });
      const seconds = (Date.now() - startedAt) / 1000;
      patch({ sent: before + now, speed: seconds > 0.5 ? now / seconds : 0 });
    };
    report();

    const queue = [...missing];
    let problem: unknown = null;

    const sendOne = async (n: number) => {
      const start = n * current.chunkSize;
      const blob = current.file.slice(start, start + sizeOf(n));
      const checksum = await sha256Hex(blob);
      for (let attempt = 1; ; attempt++) {
        try {
          await putChunk(current, n, blob, checksum, signal, (bytes) => {
            progress.set(n, Math.min(bytes, blob.size));
            report();
          });
          progress.set(n, blob.size);
          return report();
        } catch (error) {
          progress.set(n, 0);
          const refused = error instanceof HttpError && error.status < 500;   // trying again won't help
          if (signal.aborted || refused || attempt >= RETRIES) throw error;
          await wait(1000 * 2 ** (attempt - 1), signal);                      // 1 s, 2 s, 4 s
        }
      }
    };

    const worker = async () => {
      while (queue.length && !signal.aborted) {
        try {
          await sendOne(queue.shift()!);
        } catch (error) {
          if (signal.aborted) return;
          problem = error;
          stop();                                                            // one chunk gave up: stop the others too
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (problem) throw problem;
  }

  // ---------- The whole upload. Also used by Resume: the Gateway tells us what is missing ----------
  async function run(file: File, options: UploadOptions = { visibility: 'public' }) {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    const { signal } = mine;
    let stopped = false;                    // true: stopped by an error, not by Pause

    patch({ phase: 'uploading', error: '', speed: 0 });
    try {
      if (!job.current) {
        const started = await api<StartedUpload>('/videos', { method: 'POST', body: { totalSize: file.size, title: file.name.replace(/\.[a-z0-9]{2,4}$/i, ''), ...options } });
        if (signal.aborted) return;
        const saved: Saved = { ...started, fileName: file.name, fileSize: file.size };
        sessionStorage.setItem(SAVED_KEY, JSON.stringify(saved));
        job.current = { ...saved, file };
      }
      const current = job.current;
      patch({ publicId: current.publicId });

      const status = await call<Status>(current, '', 'GET', signal);
      if (status.status === 'UPLOADING') {
        await sendChunks(current, status.missing, signal, () => { stopped = true; mine.abort(); });
        if (signal.aborted) return;
        await call(current, '/complete', 'POST', signal);
      } else if (status.status === 'UPLOADED') {
        await call(current, '/complete', 'POST', signal);   // maybe it was never queued: ask again
      }
      await waitUntilReady(current, signal);
    } catch (error) {
      if (signal.aborted && !stopped) return;               // Pause, or a newer upload took over
      if (error instanceof HttpError && error.status === 401) {
        // The Gateway deletes uploads nobody touched for a while
        forget();
        job.current = null;
        return setState({ ...IDLE, error: 'That upload has expired. Please choose the file again.' });
      }
      const message = error instanceof Error ? error.message : 'Something went wrong';
      if (!job.current) return setState({ ...IDLE, error: message });
      patch({ phase: 'paused', speed: 0, error: message });
    }
  }

  const reset = () => {
    controller.current?.abort();
    job.current = null;
    forget();
    setUnfinished(null);
    setState(IDLE);
  };

  const value: UploadValue = {
    state,
    unfinished,
    start: (file, options) => {
      if (!file.size) return setState({ ...IDLE, error: 'This file is empty.' });
      if (file.type && !file.type.startsWith('video/')) return setState({ ...IDLE, error: 'Please choose a video file.' });
      if (!window.crypto?.subtle) return setState({ ...IDLE, error: 'Uploads need a secure page: open the dashboard with https:// or on localhost.' });

      const same = unfinished && unfinished.fileName === file.name && unfinished.fileSize === file.size;
      job.current = same ? { ...unfinished, file } : null;
      if (!same) forget();
      setUnfinished(null);
      setState({ ...IDLE, fileName: file.name, size: file.size });
      void run(file, options);
    },
    pause: () => {
      controller.current?.abort();
      patch({ phase: 'paused', speed: 0 });
    },
    resume: () => {
      if (job.current) void run(job.current.file);
    },
    reset,
    cancel: () => {
      const id = job.current?.publicId;
      reset();
      if (id) api(`/videos/${id}`, { method: 'DELETE' }).catch(() => {});   // if this fails, the Gateway cleans up later
    },
  };

  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
}

export function useUpload() {
  const value = useContext(UploadContext);
  if (!value) throw new Error('useUpload must be used inside <UploadProvider>');
  return value;
}
