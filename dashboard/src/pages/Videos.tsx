import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import type { Folder, VideoPage, VideoRow } from '../api';
import { useAuth } from '../auth';
import { Button, ErrorText, linkButton, PageHeader } from '../components/ui';
import { DeleteDialog } from '../components/DeleteDialog';
import { FolderDialog } from '../components/Folders';
import { VideoCard } from '../components/VideoCard';
import { VideoModal } from '../components/VideoModal';

export function Videos() {
  const { session } = useAuth();
  const cloud = session?.cloudName ?? '';
  const [params, setParams] = useSearchParams();
  const folder = params.get('folder') ?? '';              // '' = all, 'none' = in no folder, or an id
  const search = params.get('search') ?? '';
  const [text, setText] = useState(search);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [videos, setVideos] = useState<VideoRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [playing, setPlaying] = useState<VideoRow | null>(null);
  const [deleting, setDeleting] = useState<VideoRow | null>(null);
  const [editing, setEditing] = useState<'new' | Folder | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);                               // ignore answers to an older question

  const query = useCallback((after?: string) => {
    const q = new URLSearchParams();
    if (folder) q.set('folder', folder);
    if (search) q.set('search', search);
    if (after) q.set('after', after);
    return `/videos?${q}`;
  }, [folder, search]);

  const load = useCallback(() => {
    const mine = ++request.current;
    api<VideoPage>(query())
      .then((page) => { if (mine === request.current) { setVideos(page.videos); setNext(page.next); setError(''); } })
      .catch((err) => { if (mine === request.current) setError(err.message); });
  }, [query]);
  const loadFolders = useCallback(() => { api<Folder[]>('/folders').then(setFolders).catch((err) => setError(err.message)); }, []);
  useEffect(() => { setVideos(null); load(); }, [load]);
  useEffect(loadFolders, [loadFolders]);

  async function more() {
    const mine = request.current;
    try {
      const page = await api<VideoPage>(query(next ?? undefined));
      if (mine !== request.current) return;
      setVideos((rows) => [...(rows ?? []), ...page.videos]);
      setNext(page.next);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // Search a moment after the last letter
  useEffect(() => {
    if (text.trim() === search) return;
    const timer = setTimeout(() => setParams((p) => { if (text.trim()) p.set('search', text.trim()); else p.delete('search'); return p; }, { replace: true }), 300);
    return () => clearTimeout(timer);
  }, [text, search, setParams]);

  // While something on this page is processing, refresh only those videos
  const busyIds = videos?.filter((v) => v.status !== 'READY' && v.status !== 'FAILED').map((v) => v.publicId).slice(0, 10).join(',') ?? '';
  useEffect(() => {
    if (!busyIds) return;
    const timer = setInterval(() => {
      for (const id of busyIds.split(',')) {
        api<VideoRow>(`/videos/${id}`).then((row) => setVideos((rows) => rows?.map((v) => (v.publicId === id ? row : v)) ?? null)).catch(() => {});
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [busyIds]);

  const current = folders.find((f) => f.id === folder);
  const open = (id: string) => setParams((p) => { if (id) p.set('folder', id); else p.delete('folder'); return p; });
  const tab = (id: string, label: string, count?: number) => (
    <button key={id} type="button" aria-pressed={folder === id} onClick={() => open(id)}
      className={`max-w-64 shrink-0 cursor-pointer truncate border px-3 py-1.5 text-sm transition ${folder === id ? 'border-white bg-white text-black' : 'border-neutral-800 text-neutral-300 hover:border-neutral-500'}`}>
      {label}{count !== undefined && <span className={folder === id ? 'text-neutral-600' : 'text-neutral-500'}> {count}</span>}
    </button>
  );

  async function removeFolder(f: Folder) {
    if (!confirm(`Delete the folder "${f.name}"? Its ${f.videos} videos are not deleted.`)) return;
    try {
      await api(`/folders/${f.id}`, { method: 'DELETE' });
      open('');
      loadFolders();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title={current?.name ?? 'Videos'}
        description={current ? 'Folder' : 'Everything uploaded to your cloud.'}
        action={<Link to={current ? `/upload?folder=${current.id}` : '/upload'} className={linkButton}>Upload video</Link>}
      />
      <ErrorText message={error} />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {tab('', 'All')}
        {folders.map((f) => tab(f.id, f.name, f.videos))}
        {folders.length > 0 && tab('none', 'No folder')}
        <button type="button" onClick={() => setEditing('new')} className="cursor-pointer px-3 py-1.5 text-sm text-neutral-400 hover:text-white">New folder</button>
      </div>
      <div className="mb-8 flex flex-wrap items-center gap-x-6 gap-y-3">
        <input type="search" aria-label="Search videos" placeholder="Search by title" value={text} onChange={(e) => setText(e.target.value)}
          className="w-full max-w-sm border border-neutral-800 bg-black px-3 py-2 text-sm outline-none placeholder:text-neutral-500 focus:border-white" />
        {current && (
          <>
            <button type="button" onClick={() => setEditing(current)} className="text-sm text-neutral-400 hover:text-white">Rename folder</button>
            <button type="button" onClick={() => removeFolder(current)} className="text-sm text-neutral-400 hover:text-white">Delete folder</button>
          </>
        )}
      </div>

      {videos === null && !error && <p className="text-sm text-neutral-400">Loading…</p>}
      {videos?.length === 0 && (
        <div className="border border-dashed border-neutral-700 px-6 py-16 text-center">
          <p className="text-lg">{search ? 'No video with this title' : folder ? 'This folder is empty' : 'No videos yet'}</p>
          <p className="mt-2 text-sm text-neutral-400">
            {search ? 'Try fewer letters, or search in All.' : folder ? 'Upload into it, or open a video and choose this folder.' : 'Upload your first video and it will appear here, ready to play.'}
          </p>
        </div>
      )}
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {videos?.map((v) => <VideoCard key={v.publicId} video={v} cloud={cloud} onPlay={() => setPlaying(v)} onDelete={() => setDeleting(v)} />)}
      </div>
      {next && <div className="mt-8 text-center"><Button variant="outline" onClick={more}>Show more</Button></div>}

      {editing && (
        <FolderDialog
          folder={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => { setEditing(null); loadFolders(); open(id); }}
        />
      )}
      {deleting && (
        <DeleteDialog
          video={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => { setVideos((rows) => rows?.filter((v) => v.publicId !== deleting.publicId) ?? null); setDeleting(null); loadFolders(); }}
        />
      )}
      {playing && <VideoModal video={{ ...playing, cloud }} onClose={() => setPlaying(null)} />}
    </>
  );
}
