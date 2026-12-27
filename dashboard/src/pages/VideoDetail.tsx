import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, embedUrl, shareLink } from '../api';
import type { Folder, VideoRow } from '../api';
import { useAuth } from '../auth';
import { DeleteDialog } from '../components/DeleteDialog';
import { Button, CodeBlock, CopyButton, ErrorText, Input, PageHeader, StatusBadge } from '../components/ui';
import { VideoFrame } from '../components/VideoModal';
import { Subtitles } from '../components/Subtitles';
import { VideoStats } from '../components/VideoStats';

export function VideoDetail() {
  const { publicId = '' } = useParams();
  const { session } = useAuth();
  const cloud = session?.cloudName ?? '';
  const navigate = useNavigate();
  const [video, setVideo] = useState<VideoRow | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [captions, setCaptions] = useState(0);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    Promise.all([api<VideoRow>(`/videos/${publicId}`), api<Folder[]>('/folders')])
      .then(([v, f]) => { setVideo(v); setTitle(v.title ?? ''); setFolders(f); })
      .catch((err) => setError(err.message));
  }, [publicId]);

  async function change(body: { title?: string; folderId?: string | null; visibility?: string }) {
    setError('');
    try {
      const updated = await api<VideoRow>(`/videos/${publicId}`, { method: 'PATCH', body });
      setVideo(updated);
      setTitle(updated.title ?? '');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!video) return <><ErrorText message={error} />{!error && <p className="text-sm text-neutral-400">Loading…</p>}</>;

  const ready = video.status === 'READY';
  const isPrivate = video.visibility === 'private';
  const playable = { cloud, publicId, playToken: video.playToken };
  const frame = (src: string) => `<iframe src="${src}" style="width:100%;aspect-ratio:16/9;border:0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
  const signed = `import { createEmbedUrl } from './sdk/index.js';

// FIRST check that this student bought the course
const src = createEmbedUrl({
  appUrl: '${window.location.origin}',
  cloudName: '${cloud}',
  apiKey: process.env.READ_KEY,        // a "read" key
  apiSecret: process.env.READ_SECRET,
  publicId: '${publicId}',
  viewer: student.phone,               // the watermark on the video
  expiresInSeconds: 3 * 3600,
});
// then, in your page:  <iframe src={src} allow="fullscreen" allowfullscreen></iframe>`;

  return (
    <>
      <p className="mb-6 text-sm"><Link to={video.folderId ? `/videos?folder=${video.folderId}` : '/videos'} className="text-neutral-400 hover:text-white">Back to videos</Link></p>
      <PageHeader title={video.title || video.publicId} description={video.publicId} />
      <ErrorText message={error} />

      <div className="grid gap-8 lg:grid-cols-[3fr_2fr]">
        <div>
          {ready ? <VideoFrame video={playable} captionsVersion={captions} /> : (
            <div className="flex aspect-video items-center justify-center border border-neutral-800"><StatusBadge status={video.status} /></div>
          )}
          {video.error && <p className="mt-3 text-sm">⚠ {video.error}</p>}
        </div>

        <div className="space-y-6">
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); void change({ title }); }}>
            <Input label="Title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
            {title.trim() !== (video.title ?? '') && <Button type="submit" className="mt-3" disabled={!title.trim()}>Save title</Button>}
          </form>
          <label className="block text-sm">
            <span className="text-neutral-500">Folder</span>
            <select value={video.folderId ?? ''} onChange={(e) => change({ folderId: e.target.value || null })} className="mt-2 w-full border border-neutral-800 bg-black px-3 py-2.5">
              <option value="">No folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-neutral-500">Who can watch</span>
            <select
              value={video.visibility}
              onChange={(e) => {
                if (e.target.value === 'public' && !confirm('Make this video public? Anyone with its link will be able to watch it.')) return;
                void change({ visibility: e.target.value });
              }}
              className="mt-2 w-full border border-neutral-800 bg-black px-3 py-2.5"
            >
              <option value="public">Public: anyone with the link</option>
              <option value="private">Private: only links you create</option>
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-6">
            {ready && <CopyButton label={isPrivate ? 'Copy 6-hour HLS link' : 'Copy HLS link'} text={shareLink(playable)} />}
            <button type="button" onClick={() => setDeleting(true)} className="text-sm text-neutral-400 hover:text-white">Delete video</button>
          </div>
        </div>
      </div>

      {ready && <Subtitles publicId={publicId} duration={video.duration} onChange={() => setCaptions((n) => n + 1)} />}

      <section className="mt-14">
        <h2 className="text-lg font-medium">Put it on your website</h2>
        {!isPrivate && (
          <>
            <p className="mb-4 mt-2 max-w-2xl text-sm text-neutral-400">Paste this line where the video should appear.</p>
            <CodeBlock code={frame(embedUrl(cloud, publicId))} />
          </>
        )}
        <details className="mt-6" open={isPrivate}>
          <summary className="cursor-pointer text-sm">{isPrivate ? 'Your server creates a link for each student' : 'Show the name of the viewer on the video (watermark)'}</summary>
          <p className="mb-4 mt-3 max-w-2xl text-sm text-neutral-400">
            The link expires, and the name or phone number in <code>viewer</code> moves over the picture. It does not stop a screen recording, but it shows who made it.
          </p>
          <CodeBlock code={signed} />
        </details>
      </section>

      {ready && <VideoStats publicId={publicId} duration={video.duration} />}
      {deleting && <DeleteDialog video={video} onClose={() => setDeleting(false)} onDeleted={() => navigate('/videos', { replace: true })} />}
    </>
  );
}
