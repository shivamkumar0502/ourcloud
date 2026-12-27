import { playUrl, shareLink } from '../api';
import type { VideoRow } from '../api';
import { formatBytes, formatDate, formatDuration } from '../format';
import { CopyButton, StatusBadge } from './ui';

export function VideoCard({ video: v, cloud, onPlay, onDelete, onVisibility }: {
  video: VideoRow;
  cloud: string;
  onPlay: () => void;
  onDelete?: () => void;
  onVisibility?: () => void;
}) {
  const ready = v.status === 'READY';
  const name = v.title || v.publicId;
  const isPrivate = v.visibility === 'private';
  const playable = { cloud, publicId: v.publicId, playToken: v.playToken };

  return (
    <article className="flex min-w-0 flex-col border border-neutral-800 transition hover:border-neutral-600">
      <button
        disabled={!ready}
        onClick={onPlay}
        aria-label={ready ? `Play ${name}` : name}
        className="group relative aspect-video w-full overflow-hidden bg-neutral-950"
      >
        {ready ? (
          <>
            <img src={playUrl(playable, 'thumb.jpg')} alt="" loading="lazy" className="h-full w-full object-contain" />
            <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/40">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white pl-1 text-black opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">▶</span>
            </span>
            <span className="absolute bottom-2 right-2 bg-black/80 px-1.5 py-0.5 font-mono text-xs">{formatDuration(v.duration)}</span>
          </>
        ) : (
          <span className="flex h-full items-center justify-center"><StatusBadge status={v.status} /></span>
        )}
      </button>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-center gap-2">
          <h2 className="truncate text-sm font-medium" title={name}>{name}</h2>
          {isPrivate && <span className="shrink-0 bg-neutral-800 px-1.5 py-0.5 text-xs">Private</span>}
        </div>
        <p className="mt-1 text-xs text-neutral-400">{formatBytes(v.size)} · {formatDate(v.createdAt)}</p>
        {v.error && <p className="mt-2 line-clamp-2 text-xs" title={v.error}>⚠ {v.error}</p>}
        {ready && <p className="mt-1 truncate text-xs text-neutral-400">{v.qualities.join(', ')}</p>}
        <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-4">
          {ready && <CopyButton label={isPrivate ? 'Copy 6-hour link' : 'Copy link'} text={shareLink(playable)} />}
          {onVisibility && (
            <button type="button" onClick={onVisibility} className="text-sm text-neutral-400 transition hover:text-white">
              {isPrivate ? 'Make public' : 'Make private'}
            </button>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete} aria-label={`Delete ${name}`} className="text-sm text-neutral-400 transition hover:text-white">Delete</button>
          )}
        </div>
      </div>
    </article>
  );
}
