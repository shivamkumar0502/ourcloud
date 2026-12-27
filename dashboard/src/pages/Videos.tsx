import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import type { VideoRow } from '../api';
import { useAuth } from '../auth';
import { ErrorText, linkButton, PageHeader } from '../components/ui';
import { VideoCard } from '../components/VideoCard';
import { DeleteDialog } from '../components/DeleteDialog';
import { VideoModal } from '../components/VideoModal';

export function Videos() {
  const { session } = useAuth();
  const cloud = session?.cloudName ?? '';
  const [videos, setVideos] = useState<VideoRow[] | null>(null);
  const [playing, setPlaying] = useState<VideoRow | null>(null);
  const [deleting, setDeleting] = useState<VideoRow | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<VideoRow[]>('/videos')
      .then((rows) => { setVideos(rows); setError(''); })
      .catch((err) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  async function toggleVisibility(v: VideoRow) {
    const visibility = v.visibility === 'private' ? 'public' : 'private';
    if (visibility === 'public' && !confirm(`Make "${v.title || v.publicId}" public? Anyone with its link will be able to watch it.`)) return;
    try {
      const updated = await api<VideoRow>(`/videos/${v.publicId}`, { method: 'PATCH', body: { visibility } });
      setVideos((rows) => rows?.map((row) => (row.publicId === updated.publicId ? updated : row)) ?? null);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // While anything is still uploading or processing, refresh every 5 seconds
  const busy = videos?.some((v) => v.status !== 'READY' && v.status !== 'FAILED');
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [busy, load]);

  return (
    <>
      <PageHeader
        title="Videos"
        description="Everything uploaded to your cloud."
        action={<Link to="/upload" className={linkButton}>Upload video</Link>}
      />
      <ErrorText message={error} />

      {videos === null && !error && <p className="text-sm text-neutral-400">Loading…</p>}
      {videos?.length === 0 && (
        <div className="border border-dashed border-neutral-700 px-6 py-16 text-center">
          <p className="text-lg">No videos yet</p>
          <p className="mt-2 text-sm text-neutral-400">Upload your first video and it will appear here, ready to play.</p>
        </div>
      )}
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {videos?.map((v) => <VideoCard key={v.publicId} video={v} cloud={cloud} onPlay={() => setPlaying(v)} onDelete={() => setDeleting(v)} onVisibility={() => toggleVisibility(v)} />)}
      </div>

      {deleting && (
        <DeleteDialog
          video={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => { setVideos((rows) => rows?.filter((v) => v.publicId !== deleting.publicId) ?? null); setDeleting(null); }}
        />
      )}
      {playing && <VideoModal video={{ ...playing, cloud }} onClose={() => setPlaying(null)} />}
    </>
  );
}
