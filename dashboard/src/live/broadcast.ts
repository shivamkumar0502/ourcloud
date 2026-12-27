// The teacher's stream: camera, screen and microphone → small pieces → Gateway.
// It lives outside React, so the class goes on while the teacher looks at another page of the dashboard.
import { useSyncExternalStore } from 'react';
import { api, loadSession } from '../api';

type State = {
  classId: string;
  camera: boolean;
  screen: boolean;
  mic: boolean;
  sending: boolean;            // "Go live" was pressed
  slow: boolean;               // the internet cannot keep up
  offline: boolean;            // nothing gets through at the moment
  error: string;
  preview: MediaStream | null;
};
const EMPTY: State = { classId: '', camera: false, screen: false, mic: false, sending: false, slow: false, offline: false, error: '', preview: null };

// Chrome and Edge can mix screen and camera. The TypeScript library does not know these two yet.
type TrackProcessor = new (options: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };
type TrackGenerator = new (options: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };
const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } = globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessor; MediaStreamTrackGenerator?: TrackGenerator };
export const canMix = Boolean(Processor && Generator && typeof OffscreenCanvas !== 'undefined');
export const canShareScreen = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
export const canGoLive = typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices);

const TYPES = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
const BITRATES = [2_500_000, 1_200_000, 600_000];       // one step down whenever the internet cannot keep up
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

function explain(error: unknown, what: string) {
  const name = (error as Error).name;
  if (name === 'NotAllowedError') return `The browser may not use your ${what}. Allow it with the icon beside the address, then try again.`;
  if (name === 'NotFoundError') return `No ${what} was found.`;
  if (name === 'NotReadableError') return `Another program is using your ${what}. Close it, then try again.`;
  return `Your ${what} could not be started.`;
}

class Broadcast {
  state = EMPTY;
  private listeners = new Set<() => void>();
  private streams: { camera?: MediaStream; screen?: MediaStream; mic?: MediaStream } = {};
  private worker?: Worker;
  private mixed?: MediaStreamTrack;
  private audio?: { ctx: AudioContext; out: MediaStreamAudioDestinationNode; mic?: MediaStreamAudioSourceNode; screen?: MediaStreamAudioSourceNode };
  private recorder?: MediaRecorder;
  private take = '';
  private queue: Blob[] = [];
  private seq = 0;
  private step = 0;

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(change: Partial<State>) { this.state = { ...this.state, ...change }; this.listeners.forEach((l) => l()); }

  open(classId: string) {
    if (this.state.classId === classId) return;
    if (this.state.sending) return;                     // another class is running: its page shows it
    this.close();
    this.set({ classId });
  }

  // ---------- Sources ----------
  private sound() {
    if (!this.audio) {
      const ctx = new AudioContext({ sampleRate: 48000 });
      const out = ctx.createMediaStreamDestination();
      // Always a sound track, even without a microphone: a silent one
      const silence = ctx.createConstantSource();
      silence.offset.value = 0;
      silence.connect(out);
      silence.start();
      this.audio = { ctx, out };
    }
    void this.audio.ctx.resume();
    return this.audio;
  }

  private picture(source: 'camera' | 'screen') {
    const track = this.streams[source]?.getVideoTracks()[0];
    if (canMix) {
      if (!this.worker) {
        this.worker = new Worker(new URL('./mixer.worker.ts', import.meta.url), { type: 'module' });
        const generator = new Generator!({ kind: 'video' });
        this.mixed = generator;
        this.worker.postMessage({ out: generator.writable }, [generator.writable]);
      }
      const stream = track ? new Processor!({ track }).readable : null;
      this.worker.postMessage({ source, stream }, stream ? [stream] : []);
    }
    const shown = this.videoTrack();
    const before = this.state.preview?.getVideoTracks()[0];
    if (shown !== before) {
      this.set({ preview: shown ? new MediaStream([shown]) : null });
      if (this.state.sending) this.restart();           // without the mixer, another source means a new take
    }
  }
  private videoTrack() {
    const { camera, screen } = this.streams;
    if (canMix) return camera || screen || this.state.sending ? this.mixed : undefined;
    return (screen ?? camera)?.getVideoTracks()[0];
  }

  async setCamera(on: boolean) {
    this.set({ error: '' });
    if (!on) { this.streams.camera?.getTracks().forEach((t) => t.stop()); delete this.streams.camera; this.picture('camera'); return this.set({ camera: false }); }
    try {
      this.streams.camera = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
      this.streams.camera.getVideoTracks()[0].onended = () => void this.setCamera(false);
      this.picture('camera');
      this.set({ camera: true });
    } catch (error) { this.set({ error: explain(error, 'camera') }); }
  }

  async setScreen(on: boolean) {
    this.set({ error: '' });
    if (!on) {
      this.streams.screen?.getTracks().forEach((t) => t.stop());
      delete this.streams.screen;
      this.audio?.screen?.disconnect();
      this.picture('screen');
      return this.set({ screen: false });
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15, width: { max: 1920 } }, audio: true });
      this.streams.screen = stream;
      stream.getVideoTracks()[0].onended = () => void this.setScreen(false);      // "Stop sharing" in the browser
      if (stream.getAudioTracks().length) {
        const audio = this.sound();
        audio.screen = audio.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        audio.screen.connect(audio.out);
      }
      this.picture('screen');
      this.set({ screen: true });
    } catch (error) { if ((error as Error).name !== 'NotAllowedError') this.set({ error: explain(error, 'screen') }); }   // "Cancel" is no error
  }

  async setMic(on: boolean) {
    this.set({ error: '' });
    if (!on) { this.audio?.mic?.disconnect(); this.streams.mic?.getTracks().forEach((t) => t.stop()); delete this.streams.mic; return this.set({ mic: false }); }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      this.streams.mic = stream;
      stream.getAudioTracks()[0].onended = () => void this.setMic(false);
      const audio = this.sound();
      audio.mic = audio.ctx.createMediaStreamSource(stream);
      audio.mic.connect(audio.out);
      this.set({ mic: true });
    } catch (error) { this.set({ error: explain(error, 'microphone') }); }
  }

  // ---------- Sending ----------
  goLive() {
    this.step = 0;
    this.set({ sending: true, error: '', slow: false, offline: false });
    this.restart();
  }

  private restart() {
    const old = this.recorder;
    this.recorder = undefined;
    if (old && old.state !== 'inactive') old.stop();
    const picture = this.videoTrack();
    if (!this.state.sending || !picture) return;        // nothing to show now: it goes on with the next source
    const take = newToken();
    this.take = take;
    this.queue = [];
    this.seq = 0;
    const recorder = new MediaRecorder(new MediaStream([picture, ...this.sound().out.stream.getAudioTracks()]), {
      mimeType: TYPES.find((t) => MediaRecorder.isTypeSupported(t)), videoBitsPerSecond: BITRATES[this.step], audioBitsPerSecond: 96_000,
    });
    recorder.ondataavailable = ({ data }) => { if (this.take === take && data.size) { this.queue.push(data); void this.pump(take); } };
    recorder.onerror = () => { if (this.take === take) setTimeout(() => this.restart(), 1000); };
    recorder.start(1000);
    this.recorder = recorder;
  }

  private pumping = '';
  private async pump(take: string) {
    if (this.pumping === take) return;
    this.pumping = take;
    try {
      while (this.take === take && this.queue.length) {
        if (this.queue.length > 12 && !this.state.slow) this.set({ slow: true });
        if (this.queue.length < 3 && this.state.slow) this.set({ slow: false });
        if (this.queue.length > 25) {                   // 25 seconds behind: leave the gap, and send a smaller picture
          this.step = Math.min(this.step + 1, BITRATES.length - 1);
          return this.restart();
        }
        const res = await fetch(`/api/live/${this.state.classId}/ingest/${take}/${this.seq}`, {
          method: 'POST', body: this.queue[0], headers: { Authorization: `Bearer ${loadSession()?.token}`, 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(20_000),
        }).catch(() => null);
        if (this.take !== take) return;
        if (res?.ok) {
          this.queue.shift();
          this.seq++;
          if (this.state.offline) this.set({ offline: false });
        } else if (res?.status === 409) {               // the server has lost the thread: begin a new take
          await new Promise((r) => setTimeout(r, 1000));
          if (this.take === take) this.restart();
          return;
        } else if (res && res.status >= 400 && res.status < 500) {
          const { error } = await res.json().catch(() => ({ error: '' }));
          this.stopSending();
          return this.set({ error: error || 'The stream was refused' });
        } else {
          if (!this.state.offline) this.set({ offline: true });
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    } finally { if (this.pumping === take) this.pumping = ''; }
  }

  private stopSending() {
    this.take = '';
    this.queue = [];
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = undefined;
    this.set({ sending: false, slow: false, offline: false });
  }

  async end() {
    const id = this.state.classId;
    await api(`/live/${id}/end`, { method: 'POST' });
    this.close();
    this.set({ classId: id });
  }

  // Camera, screen and microphone off
  close() {
    if (this.state === EMPTY) return;
    this.stopSending();
    Object.values(this.streams).forEach((s) => s?.getTracks().forEach((t) => { t.onended = null; t.stop(); }));
    this.streams = {};
    this.worker?.terminate();
    this.worker = undefined;
    this.mixed?.stop();
    this.mixed = undefined;
    void this.audio?.ctx.close();
    this.audio = undefined;
    this.set(EMPTY);
  }
}

export const broadcast = new Broadcast();
export const useBroadcast = () => useSyncExternalStore(broadcast.subscribe, () => broadcast.state);

if (typeof window !== 'undefined') window.addEventListener('beforeunload', (event) => { if (broadcast.state.sending) event.preventDefault(); });
