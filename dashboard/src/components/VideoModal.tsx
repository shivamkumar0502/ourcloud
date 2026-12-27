import { lazy, Suspense, useEffect, useRef } from 'react';
import { playUrl, shareLink } from '../api';
import type { Playable } from '../api';
import { CopyButton } from './ui';

const Player = lazy(() => import('./Player'));   // the player is big: load it only when somebody watches

export type Watch = Playable & { title?: string };

// The player as the owner sees it: not counted in the statistics
export function VideoFrame({ video, autoPlay, captionsVersion }: { video: Playable; autoPlay?: boolean; captionsVersion?: number }) {
  return (
    <Suspense fallback={<div className="aspect-video w-full bg-neutral-950" />}>
      <Player src={playUrl(video, 'master.m3u8')} poster={playUrl(video, 'thumb.jpg')} resumeKey={`${video.cloud}/${video.publicId}`} autoPlay={autoPlay}
        captions={playUrl(video, 'subtitles')} captionsVersion={captionsVersion} />
    </Suspense>
  );
}

export function VideoModal({ video, onClose }: { video: Watch; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();                        // the browser handles Escape and keyboard focus
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={video.title || video.publicId}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="m-auto w-full max-w-4xl border border-neutral-800 bg-black p-0 text-white backdrop:bg-black/85"
    >
      <div className="p-4 sm:p-6">
        <div className="mb-4 flex items-start justify-between gap-6">
          <div className="min-w-0">
            <p className="truncate font-medium">{video.title || video.publicId}</p>
            {video.title && <p className="mt-1 truncate font-mono text-xs text-neutral-400">{video.publicId}</p>}
          </div>
          <button onClick={onClose} className="shrink-0 text-sm text-neutral-400 transition hover:text-white">Close ✕</button>
        </div>
        <VideoFrame video={video} autoPlay />
        <div className="mt-4 border-t border-neutral-800 pt-4">
          <CopyButton label={video.playToken ? 'Copy 6-hour link' : 'Copy video link'} text={shareLink(video)} />
        </div>
      </div>
    </dialog>
  );
}
