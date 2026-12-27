import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';

// Plays an HLS master playlist: hls.js on Chrome/Firefox/Edge, native on Safari
export default function Player({ src }: { src: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<number[]>([]);   // heights, e.g. [360, 480, 720]
  const [chosen, setChosen] = useState(-1);             // -1 = automatic
  const [playing, setPlaying] = useState(-1);           // the quality on screen now
  const [error, setError] = useState('');

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setLevels([]);
    setChosen(-1);
    setPlaying(-1);
    setError('');

    if (Hls.isSupported()) {
      const hls = new Hls();
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => setLevels(data.levels.map((l) => l.height)));
      hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => setPlaying(data.level));
      hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) setError('This video could not be played. Please try again.'); });
      hls.loadSource(src);
      hls.attachMedia(video);
      return () => { hls.destroy(); hlsRef.current = null; };
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
      return () => { video.removeAttribute('src'); video.load(); };
    }
    setError('This browser cannot play the video.');
  }, [src]);

  function choose(level: number) {
    if (hlsRef.current) hlsRef.current.nextLevel = level;   // switches at the next segment, without a pause
    setChosen(level);
  }

  const button = (level: number, label: string) => (
    <button
      key={level}
      type="button"
      aria-pressed={chosen === level}
      onClick={() => choose(level)}
      className={`border px-2.5 py-1 font-mono text-xs transition ${
        chosen === level ? 'border-white bg-white text-black' : 'border-neutral-700 text-neutral-400 hover:border-white hover:text-white'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div>
      <video ref={videoRef} controls autoPlay playsInline className="aspect-video max-h-[70vh] w-full bg-black" />
      {error && <p role="alert" className="mt-3 text-sm">⚠ {error}</p>}
      {levels.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs text-neutral-400">Quality</span>
          {button(-1, chosen === -1 && playing >= 0 ? `Auto (${levels[playing]}p)` : 'Auto')}
          {levels.map((height, i) => button(i, `${height}p`))}
        </div>
      )}
    </div>
  );
}
