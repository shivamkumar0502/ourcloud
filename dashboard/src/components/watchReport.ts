import { useEffect } from 'react';
import type { RefObject } from 'react';

const PARTS = 20;               // the same number as in gateway/routes/stats.js

// Tells ourcloud how much was watched and which parts of the video were reached. Totals only: no name, no address.
export function useWatchReport(videoRef: RefObject<HTMLVideoElement | null>, url?: string) {
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !url) return;
    const view = crypto.randomUUID?.() ?? Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    const reached = new Set<number>();
    let fresh: number[] = [];
    let seconds = 0;
    let last = 0;               // when we looked the last time, 0 = not playing
    let started = false;

    const look = () => {
      const now = performance.now();
      if (!video.paused && !video.seeking && video.readyState > 2 && video.duration) {
        started = true;
        if (last) seconds += Math.min(2, (now - last) / 1000);
        last = now;
        const part = Math.min(PARTS - 1, Math.floor((video.currentTime / video.duration) * PARTS));
        if (!reached.has(part)) { reached.add(part); fresh.push(part); }
      } else last = 0;
    };
    const send = (leaving = false) => {
      if (!started || (!fresh.length && seconds < 1)) return;
      const body = JSON.stringify({ view, seconds: Math.min(60, Math.round(seconds)), parts: fresh });
      fresh = [];
      seconds = 0;
      const blob = new Blob([body], { type: 'application/json' });
      if (leaving && navigator.sendBeacon?.(url, blob)) return;
      fetch(url, { method: 'POST', body: blob, keepalive: true }).catch(() => {});    // statistics must never disturb the video
    };
    const leave = () => { if (document.visibilityState === 'hidden') { look(); send(true); } };

    const looking = setInterval(look, 500);
    const first = setTimeout(() => send(), 4000);
    const sending = setInterval(() => send(), 20_000);
    document.addEventListener('visibilitychange', leave);
    return () => {
      send(true);
      clearInterval(looking); clearTimeout(first); clearInterval(sending);
      document.removeEventListener('visibilitychange', leave);
    };
  }, [videoRef, url]);
}
