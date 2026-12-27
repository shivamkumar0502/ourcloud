import { playUrl, publicLink } from '../api';
import type { VideoRow } from '../api';
import { formatBytes, formatDate, formatDuration } from '../format';
import { CopyButton, StatusBadge } from './ui';

export function VideoCard({ video: v, cloud, onPlay }: { video: VideoRow; cloud: string; onPlay: () => void }) {
  const ready = v.status === 'READY';
  const name = v.title || v.publicId;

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
            <img src={playUrl(cloud, v.publicId, 'thumb.jpg')} alt="" loading="lazy" className="h-full w-full object-contain" />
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
        <h2 className="truncate text-sm font-medium" title={name}>{name}</h2>
        <p className="mt-1 text-xs text-neutral-400">{formatBytes(v.size)} · {formatDate(v.createdAt)}</p>
        {v.error && <p className="mt-2 line-clamp-2 text-xs" title={v.error}>⚠ {v.error}</p>}
        {ready && (
          <div className="mt-auto flex items-center justify-between gap-3 pt-4">
            <span className="truncate font-mono text-xs text-neutral-400">{v.qualities.join(' · ')}</span>
            <CopyButton label="Copy link" text={publicLink(cloud, v.publicId)} />
          </div>
        )}
      </div>
    </article>
  );
}
