import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import type { ApiKeyRow, Me, VideoRow } from '../api';
import { useAuth } from '../auth';
import { formatBytes, formatDate } from '../format';
import { Button, ErrorText, linkButton, PageHeader } from '../components/ui';
import { VideoCard } from '../components/VideoCard';
import { VideoModal } from '../components/VideoModal';

export function Overview() {
  const { session, logoutEverywhere } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [videos, setVideos] = useState<VideoRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [playing, setPlaying] = useState<VideoRow | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api<Me>('/accounts/me'), api<ApiKeyRow[]>('/keys'), api<VideoRow[]>('/videos')])
      .then(([meData, keyData, videoData]) => {
        setMe(meData);
        setKeys(keyData);
        setVideos(videoData);
        setLoaded(true);
      })
      .catch((err) => setError(err.message));
  }, []);

  const count = (...statuses: string[]) => videos.filter((v) => statuses.includes(v.status)).length;
  const failed = count('FAILED');
  const stats = [
    { label: 'Videos ready', value: count('READY') },
    { label: 'In progress', value: count('UPLOADING', 'UPLOADED', 'PROCESSING') },
    { label: 'Private', value: videos.filter((v) => v.visibility === 'private').length },
    { label: 'Active API keys', value: keys.filter((k) => k.status === 'active').length },
  ];

  async function onLogoutEverywhere() {
    if (!confirm('Log out on every device? All login sessions will stop working. API keys keep working.')) return;
    try {
      await logoutEverywhere();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title={session?.cloudName ?? 'Overview'}
        description={me ? `Signed in as ${me.email}` : error ? undefined : 'Loading…'}
        action={<Link to="/upload" className={linkButton}>Upload video</Link>}
      />
      <ErrorText message={error} />

      {/* Stats */}
      <div className="grid grid-cols-2 border-l border-t border-neutral-800 md:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="border-b border-r border-neutral-800 p-6">
            <p className="text-sm text-neutral-500">{s.label}</p>
            <p className="mt-2 text-3xl font-medium tabular-nums">{loaded ? s.value : '–'}</p>
          </div>
        ))}
      </div>

      {me && (
        <div className="mt-6">
          <p className="flex justify-between text-sm">
            <span>Storage</span>
            <span className="tabular-nums text-neutral-400">{formatBytes(me.storage.used) === '—' ? '0 B' : formatBytes(me.storage.used)} of {formatBytes(me.storage.limit)}</span>
          </p>
          <div role="meter" aria-label="Storage used" aria-valuemin={0} aria-valuemax={me.storage.limit} aria-valuenow={me.storage.used} className="mt-2 h-1.5 bg-neutral-800">
            <div className="h-full bg-white" style={{ width: `${Math.min(100, (me.storage.used / me.storage.limit) * 100)}%` }} />
          </div>
        </div>
      )}

      {failed > 0 && (
        <p className="mt-4 text-sm">
          {failed} {failed === 1 ? 'video' : 'videos'} could not be processed.{' '}
          <Link to="/videos" className="underline underline-offset-4">See why</Link>
        </p>
      )}

      {/* Latest videos */}
      {videos.length > 0 && (
        <section className="mt-12">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-lg font-medium">Latest videos</h2>
            <Link to="/videos" className="text-sm text-neutral-400 hover:text-white">See all</Link>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {videos.slice(0, 3).map((v) => (
              <VideoCard key={v.publicId} video={v} cloud={session?.cloudName ?? ''} onPlay={() => setPlaying(v)} />
            ))}
          </div>
        </section>
      )}

      {/* Danger zone */}
      <div className="mt-16 flex flex-wrap items-center justify-between gap-4 border border-dashed border-neutral-700 p-6">
        <div>
          <p className="font-medium">Log out everywhere</p>
          <p className="mt-1 text-sm text-neutral-500">Ends every login on every device. API keys keep working. This login ends by itself on {formatDate(session?.expiresAt)}.</p>
        </div>
        <Button variant="outline" onClick={onLogoutEverywhere}>
          Log out everywhere
        </Button>
      </div>

      {playing && <VideoModal video={{ ...playing, cloud: session?.cloudName ?? '' }} onClose={() => setPlaying(null)} />}
    </>
  );
}