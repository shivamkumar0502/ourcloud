import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import type { Folder, Me, VideoRow, Visibility } from '../api';
import { useAuth } from '../auth';
import { formatBytes } from '../format';
import { Button, ErrorText, linkButtonOutline, PageHeader } from '../components/ui';
import { VideoModal } from '../components/VideoModal';
import { useUpload } from '../upload';
import type { Phase } from '../upload';

const STEPS = ['Upload', 'Process', 'Ready'];
const stepOf: Record<Phase, number> = { idle: 0, uploading: 0, paused: 0, processing: 1, failed: 1, ready: 2 };

function timeLeft(seconds: number) {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} s left`;
  return `${Math.ceil(seconds / 60)} min left`;
}

// Remember the choice: a coaching class that uploads private videos should not have to choose every time
const VISIBILITY_KEY = 'ourcloud.visibility';
function lastVisibility(): Visibility {
  try { return localStorage.getItem(VISIBILITY_KEY) === 'private' ? 'private' : 'public'; } catch { return 'public'; }
}

const WHO: { value: Visibility; title: string; text: string }[] = [
  { value: 'public', title: 'Public', text: 'Anyone with the link can watch.' },
  { value: 'private', title: 'Private', text: 'Only links you create can play it, and they expire.' },
];

function DropZone() {
  const { state, unfinished, start } = useUpload();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>(lastVisibility);
  const [me, setMe] = useState<Me | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [params, setParams] = useSearchParams();
  const folderId = params.get('folder') ?? '';
  useEffect(() => { api<Folder[]>('/folders').then(setFolders).catch(() => {}); }, []);
  useEffect(() => { api<Me>('/accounts/me').then(setMe).catch(() => {}); }, [state.error]);

  function choose(next: Visibility) {
    setVisibility(next);
    try { localStorage.setItem(VISIBILITY_KEY, next); } catch { /* private window: just don't remember it */ }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file) start(file, { visibility, folderId: folderId || undefined });
  }

  return (
    <>
      <ErrorText message={state.error} />
      {unfinished && (
        <p className="mb-6 border border-neutral-700 px-4 py-3 text-sm">
          <span className="break-all font-medium">{unfinished.fileName}</span> was not finished. Choose the same file to continue where it stopped.
        </p>
      )}
      <fieldset className="mb-6">
        <legend className="mb-3 text-sm text-neutral-400">Who can watch this video?</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {WHO.map((w) => (
            <label key={w.value} className="cursor-pointer border border-neutral-800 p-4 transition hover:border-neutral-500 has-checked:border-white has-focus-visible:outline-2 has-focus-visible:outline-white">
              <span className="flex items-center gap-3 font-medium">
                <input type="radio" name="visibility" value={w.value} checked={visibility === w.value} onChange={() => choose(w.value)} className="accent-white" />
                {w.title}
              </span>
              <span className="mt-1 block pl-7 text-sm text-neutral-400">{w.text}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {folders.length > 0 && (
        <label className="mb-6 block text-sm">
          <span className="text-neutral-400">Folder</span>
          <select value={folderId} onChange={(e) => setParams(e.target.value ? { folder: e.target.value } : {}, { replace: true })} className="mt-3 block w-full border border-neutral-800 bg-black px-3 py-2.5 sm:max-w-sm">
            <option value="">No folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      )}
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={`flex flex-col items-center border border-dashed px-6 py-20 text-center transition ${
          over ? 'border-white bg-neutral-900' : 'border-neutral-700'
        }`}
      >
        <p className="text-xl font-medium">Drop a video here</p>
        <p className="mt-2 text-sm text-neutral-400">MP4, MOV, MKV or WebM{me && `, up to ${formatBytes(me.storage.maxUpload)}`}</p>
        {me && <p className="mt-1 text-sm text-neutral-400">{formatBytes(Math.max(0, me.storage.limit - me.storage.used))} of storage left</p>}
        <Button className="mt-8" onClick={() => input.current?.click()}>Choose video</Button>
        <input
          ref={input}
          type="file"
          accept="video/*,.mkv"
          aria-label="Video file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';                 // so the same file can be chosen again
            if (file) start(file, { visibility, folderId: folderId || undefined });
          }}
        />
      </div>
    </>
  );
}

function Progress() {
  const { session } = useAuth();
  const { state, pause, resume, reset, cancel } = useUpload();
  const [watching, setWatching] = useState<VideoRow | null>(null);
  const [error, setError] = useState('');
  const { phase } = state;
  const percent = state.size ? Math.min(100, Math.floor((state.sent / state.size) * 100)) : 0;
  const step = stepOf[phase];
  const uploading = phase === 'uploading' || phase === 'paused';

  return (
    <div className="border border-neutral-800 p-6 sm:p-8">
      <ol className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        {STEPS.map((name, i) => (
          <li key={name} aria-current={i === step ? 'step' : undefined} className={i === step ? 'text-white' : 'text-neutral-500'}>
            {i < step || phase === 'ready' ? '✓' : i === step ? '●' : '○'} {name}
          </li>
        ))}
      </ol>

      <p className="mt-8 break-all text-lg font-medium">{state.fileName}</p>
      <p className="mt-1 text-sm text-neutral-400">{formatBytes(state.size)}</p>

      {uploading && (
        <>
          <div role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-6 h-2 bg-neutral-800">
            <div className="h-full bg-white transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-3 flex flex-wrap justify-between gap-x-4 text-sm tabular-nums text-neutral-400">
            <span>{percent}% · {formatBytes(state.sent)} of {formatBytes(state.size)}</span>
            <span>
              {phase === 'paused' ? 'Paused' : state.speed > 0 && `${formatBytes(state.speed)}/s · ${timeLeft((state.size - state.sent) / state.speed)}`}
            </span>
          </p>
          {state.error && <div className="mt-6"><ErrorText message={`${state.error}. Your progress is saved: click Resume to continue.`} /></div>}
          <div className="mt-6 flex gap-3">
            {phase === 'uploading' ? <Button variant="outline" onClick={pause}>Pause</Button> : <Button onClick={resume}>Resume</Button>}
            <Button variant="ghost" onClick={() => { if (confirm('Cancel this upload? What was already sent will be deleted.')) cancel(); }}>Cancel</Button>
          </div>
        </>
      )}

      {phase === 'processing' && (
        <div className="mt-6" role="status">
          {!state.waiting && <div className="h-2 animate-pulse bg-neutral-500" />}
          {state.waiting === 'offline' && (
            <ErrorText message="The server cannot be reached. Your video is uploaded and safe; this page keeps trying to reconnect." />
          )}
          {state.waiting === 'queued' && (
            <ErrorText message="Your video is waiting in the queue: no processing worker has picked it up yet." />
          )}
          <p className="mt-3 text-sm text-neutral-400">
            Upload finished. Now creating the video qualities. You can leave this page: the video will appear in{' '}
            <Link to="/videos" className="text-white underline underline-offset-4">Videos</Link>.
          </p>
        </div>
      )}

      {phase === 'ready' && (
        <div className="mt-6" role="status">
          <ErrorText message={error} />
          <p className="text-sm text-neutral-300">Ready to watch in {state.qualities.join(', ')}.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button onClick={() => api<VideoRow>(`/videos/${state.publicId}`).then(setWatching).catch((err) => setError(err.message))}>Watch video</Button>
            <Button variant="outline" onClick={reset}>Upload another</Button>
          </div>
        </div>
      )}

      {phase === 'failed' && (
        <div className="mt-6">
          <ErrorText message={`This video could not be processed: ${state.error}`} />
          <Button onClick={reset}>Choose another video</Button>
        </div>
      )}

      {watching && (
        <VideoModal
          video={{ ...watching, cloud: session?.cloudName ?? '' }}
          onClose={() => setWatching(null)}
        />
      )}
    </div>
  );
}

export function Upload() {
  const { state } = useUpload();
  return (
    <>
      <PageHeader
        title="Upload"
        description="Add a video to your cloud."
        action={<Link to="/videos" className={linkButtonOutline}>All videos</Link>}
      />
      {state.phase === 'idle' ? <DropZone /> : <Progress />}
    </>
  );
}
