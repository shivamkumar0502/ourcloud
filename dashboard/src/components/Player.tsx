import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import Hls from 'hls.js';
import { formatDuration } from '../format';
import { CaptionText, useCaptions } from './Captions';
import { useWatchReport } from './watchReport';

type Props = {
  src: string;
  poster?: string;
  resumeKey?: string;          // remember the position under this name
  watermark?: string;          // moves over the picture, so a leaked recording shows whose it was
  reportTo?: string;           // send watch totals here (the embed player does, the dashboard does not)
  captions?: string;           // .../subtitles  → subtitles.json and subtitles/hi.vtt
  captionsVersion?: number;    // changes when the owner changed the subtitles
  autoPlay?: boolean;
  live?: boolean;              // a class that is running: no slider, always near the newest moment
  fill?: boolean;              // fill the whole page (inside an iframe)
};

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const memory = {
  read(key?: string) { try { return key ? Number(localStorage.getItem(`ourcloud.at.${key}`)) || 0 : 0; } catch { return 0; } },
  write(key: string | undefined, at: number) {
    try {
      if (!key) return;
      if (at > 0) localStorage.setItem(`ourcloud.at.${key}`, String(Math.floor(at)));
      else localStorage.removeItem(`ourcloud.at.${key}`);
    } catch { /* storage is blocked: just don't remember */ }
  },
};

// Our own controls, because the browser's fullscreen button shows only the <video> and would hide the watermark
export default function Player({ src, poster, resumeKey, watermark, reportTo, captions, captionsVersion, live = false, autoPlay = false, fill = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [chosen, setChosen] = useState(-1);
  const [level, setLevel] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [ratio, setRatio] = useState(16 / 9);
  const [buffered, setBuffered] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [full, setFull] = useState(false);
  const [resumedAt, setResumedAt] = useState(0);
  const [active, setActive] = useState(true);       // controls visible
  const [error, setError] = useState('');
  const [behind, setBehind] = useState(false);      // live: how far we are from the newest moment
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useWatchReport(videoRef, reportTo);
  const subtitles = useCaptions(captions, captionsVersion);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setLevels([]); setChosen(-1); setLevel(-1); setError(''); setResumedAt(0);

    const from = memory.read(resumeKey);
    const resume = () => {
      setDuration(video.duration);
      if (from > 10 && from < video.duration * 0.95) { video.currentTime = from; setResumedAt(from); }
    };
    video.addEventListener('loadedmetadata', resume, { once: true });
    const stop = () => video.removeEventListener('loadedmetadata', resume);

    if (Hls.isSupported()) {
      const hls = new Hls(live ? { liveSyncDurationCount: 3 } : {});
      let again: ReturnType<typeof setTimeout> | undefined;
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => setLevels(data.levels.map((l) => l.height)));
      hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => setLevel(data.level));
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        const code = data.response?.code;
        // A running class goes on, so never give up: the internet of the student or our server was away for a moment
        if (live && code !== 403) {
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else { clearTimeout(again); again = setTimeout(() => hls.loadSource(src), 3000); }
          return;
        }
        setError(code === 403 ? 'This link has expired or is not allowed to play this video.'
          : code === 404 ? 'This video does not exist or is not ready yet.'
            : 'This video could not be played. Please reload the page.');
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => { stop(); clearTimeout(again); hls.destroy(); hlsRef.current = null; };
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
      return () => { stop(); video.removeAttribute('src'); video.load(); };
    }
    setError('This browser cannot play the video.');
    return stop;
  }, [src, resumeKey, live]);

  // Save the position every 5 seconds and when leaving
  useEffect(() => {
    const video = videoRef.current;
    const save = () => {
      if (!video?.duration || !video.currentTime) return;
      memory.write(resumeKey, video.currentTime > video.duration * 0.95 ? 0 : video.currentTime);
    };
    const timer = setInterval(save, 5000);
    window.addEventListener('pagehide', save);
    return () => { save(); clearInterval(timer); window.removeEventListener('pagehide', save); };
  }, [resumeKey]);

  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', change);
    return () => { document.removeEventListener('fullscreenchange', change); clearTimeout(idle.current); };
  }, []);

  const wake = useCallback(() => {
    setActive(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setActive(false), 2800);
  }, []);

  const toggle = () => { const v = videoRef.current; if (v) { if (v.paused) v.play().catch(() => {}); else v.pause(); } };
  const seek = (to: number) => { const v = videoRef.current; if (v?.duration) { v.currentTime = Math.min(v.duration, Math.max(0, to)); setTime(v.currentTime); } };
  const toLive = () => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = hlsRef.current?.liveSyncPosition ?? (v.seekable.length ? v.seekable.end(v.seekable.length - 1) - 6 : v.currentTime);
    setBehind(false);
    v.play().catch(() => {});
  };
  const changeSpeed = (next: number) => { if (videoRef.current) videoRef.current.playbackRate = next; setSpeed(next); };
  const mute = () => { const v = videoRef.current; if (v) v.muted = !v.muted; };

  // iPhones can only show the bare <video> fullscreen. With a watermark we don't offer that.
  const iphone = typeof document !== 'undefined' && !document.fullscreenEnabled;
  const canFull = !iphone || !watermark;
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (!iphone) box.current?.requestFullscreen().catch(() => {});
    else (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  };

  function keys(event: KeyboardEvent) {
    if ((event.target as HTMLElement).tagName === 'SELECT') return;
    const onButton = (event.target as HTMLElement).tagName === 'BUTTON';
    const actions: Record<string, () => void> = {
      k: toggle, ArrowLeft: () => seek(time - 10), ArrowRight: () => seek(time + 10), m: mute, f: () => canFull && fullscreen(),
      ...(!onButton && { ' ': toggle }),
    };
    const action = actions[event.key];
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    wake();
    action();
  }

  const shown = active || !playing;
  const control = 'cursor-pointer px-2 py-1.5 text-sm text-white hover:bg-white hover:text-black focus-visible:outline-2 focus-visible:outline-white';
  // On a phone everything has to fit in one row: no arrows, and long words are cut
  const select = 'min-w-0 cursor-pointer text-ellipsis [field-sizing:content] @max-[500px]:max-w-18 @max-[500px]:appearance-none @max-[500px]:text-center bg-transparent px-1 py-1.5 text-sm text-white hover:bg-white hover:text-black focus-visible:outline-2 focus-visible:outline-white [&>option]:bg-black [&>option]:text-white';

  return (
    <div
      ref={box}
      tabIndex={-1}
      onKeyDown={keys}
      onPointerMove={wake}
      onFocus={wake}
      className={`relative overflow-hidden bg-black [container-type:size] text-white outline-none ${fill || full ? 'h-full w-full' : 'aspect-video max-h-[70vh] w-full'} ${shown ? '' : 'cursor-none'}`}
    >
      <video
        ref={videoRef}
        poster={poster}
        autoPlay={autoPlay}
        playsInline
        disablePictureInPicture={Boolean(watermark)}
        disableRemotePlayback={Boolean(watermark)}
        onClick={() => { wake(); toggle(); }}
        onContextMenu={(e) => e.preventDefault()}
        onPlay={() => { setPlaying(true); wake(); }}
        onPause={() => setPlaying(false)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onResize={(e) => { const v = e.currentTarget; if (v.videoHeight) setRatio(v.videoWidth / v.videoHeight); }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setTime(v.currentTime);
          if (live) setBehind((hlsRef.current?.liveSyncPosition ?? 0) - v.currentTime > 12);
          setBuffered(v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0);
        }}
        className="h-full w-full"
      />

      {!error && <CaptionText cues={subtitles.cues} time={time} lang={subtitles.lang} raised={shown} />}
      {watermark && <Watermark text={watermark} ratio={ratio} />}
      {waiting && !error && <span role="status" aria-label="Loading" className="pointer-events-none absolute left-1/2 top-1/2 -ml-5 -mt-5 h-10 w-10 animate-spin rounded-full border-2 border-white/30 border-t-white" />}
      {!playing && !error && !waiting && (
        <button type="button" onClick={toggle} aria-label="Play" className="absolute left-1/2 top-1/2 -ml-8 -mt-8 flex h-16 w-16 cursor-pointer items-center justify-center rounded-full bg-white text-black focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white">
          <Icon name="play" size={28} />
        </button>
      )}
      {error && <p role="alert" className="absolute inset-0 flex items-center justify-center bg-black p-6 text-center">{error}</p>}

      {!error && (
        <div className={`absolute inset-x-0 bottom-0 bg-linear-to-t from-black/90 to-transparent px-3 pb-2 pt-10 transition-opacity ${shown ? '' : 'pointer-events-none opacity-0'}`}>
          {resumedAt > 0 && time < resumedAt + 12 && (
            <p className="mb-2 px-2 text-sm">
              Continuing at {formatDuration(resumedAt)}.{' '}
              <button type="button" onClick={() => { seek(0); setResumedAt(0); }} className="cursor-pointer underline underline-offset-4">Start from the beginning</button>
            </p>
          )}
          {!live && <input
            type="range"
            aria-label="Position"
            aria-valuetext={`${formatDuration(time)} of ${formatDuration(duration)}`}
            min={0}
            max={duration || 1}
            step="any"
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
            className="seekbar"
            style={{ '--at': `${duration ? (time / duration) * 100 : 0}%`, '--loaded': `${duration ? (buffered / duration) * 100 : 0}%` } as React.CSSProperties}
          />}
          <div className="flex items-center">
            <button type="button" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} className={control}><Icon name={playing ? 'pause' : 'play'} /></button>
            <button type="button" onClick={mute} aria-label={muted ? 'Sound on' : 'Sound off'} className={control}><Icon name={muted ? 'muted' : 'sound'} /></button>
            {live && (behind
              ? <button type="button" onClick={toLive} className={`${control} whitespace-nowrap underline underline-offset-4`}>Go to live</button>
              : <span className="ml-1 bg-white px-2 py-0.5 text-xs font-medium text-black">Live</span>)}
            {!live && <span className="ml-1 whitespace-nowrap text-sm tabular-nums">{formatDuration(time) === '—' ? '0:00' : formatDuration(time)}<span className="@max-[500px]:hidden"> / {formatDuration(duration)}</span></span>}
            <span className="flex-1" />
            {subtitles.tracks.length > 0 && (
              <select aria-label="Subtitles" value={subtitles.lang} onChange={(e) => subtitles.choose(e.target.value)} className={select}>
                <option value="">No subtitles</option>
                {subtitles.tracks.map((t) => <option key={t.lang} value={t.lang}>{t.label}</option>)}
              </select>
            )}
            {!live && <select aria-label="Speed" value={speed} onChange={(e) => changeSpeed(Number(e.target.value))} className={select}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}
            </select>}
            {levels.length > 0 && (
              <select aria-label="Quality" value={chosen} onChange={(e) => { const n = Number(e.target.value); if (hlsRef.current) hlsRef.current.nextLevel = n; setChosen(n); }} className={select}>
                <option value={-1}>{chosen === -1 && level >= 0 ? `Auto (${levels[level]}p)` : 'Auto'}</option>
                {levels.map((h, i) => <option key={h} value={i}>{h}p</option>)}
              </select>
            )}
            {canFull && <button type="button" onClick={fullscreen} aria-label={full ? 'Leave fullscreen' : 'Fullscreen'} className={control}><Icon name={full ? 'small' : 'full'} /></button>}
          </div>
        </div>
      )}
    </div>
  );
}

// Jumps to another place every 7 seconds, so it cannot be cropped out or covered with one sticker
// It stays inside the picture, never on the black bars beside it.
function Watermark({ text, ratio }: { text: string; ratio: number }) {
  const [at, setAt] = useState({ left: 8, top: 12 });
  useEffect(() => {
    const timer = setInterval(() => setAt({ left: 4 + Math.random() * 60, top: 6 + Math.random() * 72 }), 7000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="pointer-events-none absolute inset-0 m-auto" style={{ aspectRatio: ratio, width: `min(100cqw, ${100 * ratio}cqh)` }}>
    <span
      data-watermark
      className="pointer-events-none absolute max-w-[34%] select-none break-words text-[clamp(0.75rem,2vw,1.35rem)] font-medium text-white opacity-45 [text-shadow:0_0_3px_#000,0_0_1px_#000]"
      style={{ left: `${at.left}%`, top: `${at.top}%` }}
    >
      {text}
    </span>
    </div>
  );
}

const PATHS = {
  play: 'M7 4v16l13-8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  sound: 'M3 9v6h4l5 5V4L7 9zM15 8.5v7a4 4 0 0 0 0-7zM15 4v2a6.5 6.5 0 0 1 0 12v2a8.5 8.5 0 0 0 0-16z',
  muted: 'M3 9v6h4l5 5V4L7 9zM21 9.4 19.6 8 17 10.6 14.4 8 13 9.4l2.6 2.6-2.6 2.6 1.4 1.4 2.6-2.6 2.6 2.6 1.4-1.4-2.6-2.6z',
  full: 'M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z',
  small: 'M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z',
};
function Icon({ name, size = 20 }: { name: keyof typeof PATHS; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}
