import { useEffect, useState } from 'react';
import { readSubtitles } from '../../../shared/vtt.js';
import type { Cue } from '../../../shared/vtt.js';

export type Track = { lang: string; label: string };
const REMEMBER = 'ourcloud.subtitles';                 // the language somebody chose last time, for every video

// Which subtitles exist, and the lines of the chosen language. We draw them ourselves:
// the browser would put them under our controls.
export function useCaptions(base?: string, version = 0) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [lang, setLang] = useState(() => { try { return localStorage.getItem(REMEMBER) ?? ''; } catch { return ''; } });
  const [cues, setCues] = useState<Cue[]>([]);

  useEffect(() => {
    let live = true;
    setTracks([]);
    if (base) {
      fetch(`${base}.json`, { cache: 'no-cache' })
        .then((res) => (res.ok ? res.json() : []))
        .then((list: Track[]) => { if (live) setTracks(list); })
        .catch(() => {});                              // a video without subtitles still plays
    }
    return () => { live = false; };
  }, [base, version]);

  const active = tracks.some((t) => t.lang === lang) ? lang : '';
  useEffect(() => {
    let live = true;
    setCues([]);
    if (base && active) {
      fetch(`${base}/${active}.vtt`, { cache: 'no-cache' })
        .then((res) => (res.ok ? res.text() : ''))
        .then((text) => { if (live) setCues(readSubtitles(text)); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, [base, active, version]);

  const choose = (next: string) => {
    setLang(next);
    try { localStorage.setItem(REMEMBER, next); } catch { /* storage is blocked: just don't remember */ }
  };
  return { tracks, lang: active, choose, cues };
}

export function CaptionText({ cues, time, lang, raised }: { cues: Cue[]; time: number; lang: string; raised: boolean }) {
  const now = cues.filter((c) => c.start <= time && time < c.end);
  if (!now.length) return null;
  return (
    <div data-captions lang={lang} className={`pointer-events-none absolute inset-x-0 flex justify-center px-4 text-center transition-[bottom] ${raised ? 'bottom-24' : 'bottom-6'}`}>
      <p className="max-w-[46ch] whitespace-pre-line bg-black/80 px-3 py-1 text-[clamp(0.9rem,2.4vw,1.6rem)] leading-snug">{now.map((c) => c.text).join('\n')}</p>
    </div>
  );
}
