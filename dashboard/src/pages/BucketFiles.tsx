import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, loadSession } from '../api';
import type { Me, Visibility } from '../api';
import { formatBytes, formatDate } from '../format';
import { Button, ErrorText, PageHeader } from '../components/ui';

type Item = { key: string; size: number; type: string; changedAt: string };
type Listing = { visibility: Visibility; files: Item[]; folders: string[]; next: string | null };
type Job = { id: number; name: string; percent: number; error?: string };

const encode = (key: string) => key.split('/').map(encodeURIComponent).join('/');
const text = 'cursor-pointer text-neutral-400 hover:text-white';

// fetch() cannot tell how much has been sent, so this one is an XMLHttpRequest
function send(path: string, file: File, onProgress: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `/api${path}`);
    request.setRequestHeader('Authorization', `Bearer ${loadSession()?.token}`);
    request.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    request.upload.onprogress = (e) => onProgress(e.total ? Math.floor((e.loaded / e.total) * 100) : 0);
    request.onload = () => {
      if (request.status < 300) return resolve();
      let message = '';
      try { message = JSON.parse(request.responseText).error; } catch { /* not from our Gateway */ }
      reject(new Error(message || `The upload failed (${request.status})`));
    };
    request.onerror = () => reject(new Error('The connection was lost, or the file was refused'));
    request.send(file);
  });
}

export function BucketFiles() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const prefix = params.get('in') ?? '';
  const navigate = useNavigate();
  const [data, setData] = useState<Listing | null>(null);
  const [role, setRole] = useState<Me['role']>('editor');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const counter = useRef(0);
  const base = `/buckets/${name}`;

  const list = useCallback((after = '') => api<Listing>(`${base}/files?${new URLSearchParams({ prefix, after })}`), [base, prefix]);
  const load = useCallback(() => list().then(setData).catch((err) => setError(err.message)), [list]);
  useEffect(() => { setData(null); void load(); }, [load]);
  useEffect(() => { api<Me>('/accounts/me').then((me) => setRole(me.role)).catch(() => {}); }, []);
  const running = jobs.some((j) => !j.error);
  useEffect(() => {
    if (!running) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [running]);

  async function upload(files: File[]) {
    setError('');
    const queue = files.map((file) => ({ file, id: counter.current++ }));
    setJobs((old) => [...old.filter((j) => !j.error), ...queue.map(({ file, id }) => ({ id, name: file.name, percent: 0 }))]);
    const change = (id: number, part: Partial<Job>) => setJobs((all) => all.map((j) => (j.id === id ? { ...j, ...part } : j)));
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { file, id } = next;
        try {
          await send(`${base}/files/${encode(prefix + file.name)}`, file, (percent) => change(id, { percent }));
          setJobs((all) => all.filter((j) => j.id !== id));
        } catch (err) { change(id, { error: (err as Error).message }); }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await load();
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    // Folders cannot be read this way: they have no type and no content
    void upload([...event.dataTransfer.items].filter((i) => i.kind === 'file' && !i.webkitGetAsEntry()?.isDirectory).map((i) => i.getAsFile()).filter((f): f is File => f !== null));
  }

  async function run(action: () => Promise<unknown>) {
    setError('');
    setNote('');
    setBusy(true);
    try { await action(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  const link = (key: string) => api<{ path: string }>(`${base}/link?${new URLSearchParams({ key })}`).then((l) => `${window.location.origin}/api${l.path}`);
  const copy = (key: string) => run(async () => {
    await navigator.clipboard.writeText(await link(key));
    setNote(data?.visibility === 'public' ? 'Link copied.' : 'Link copied. It works for 24 hours.');
  });
  const download = (key: string) => run(async () => { const url = await link(key); window.location.assign(`${url}${url.includes('?') ? '&' : '?'}download=1`); });
  const more = () => run(async () => { const page = await list(data?.next ?? ''); setData((d) => d && { ...page, files: [...d.files, ...page.files], folders: [...d.folders, ...page.folders] }); });

  const crumbs = prefix.split('/').filter(Boolean);
  const open = (folder: string) => setParams(folder ? { in: folder } : {});
  const empty = data && data.files.length + data.folders.length === 0;

  return (
    <div onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }} onDrop={drop} className={over ? 'outline-2 outline-offset-8 outline-white' : ''}>
      <p className="mb-6 text-sm"><Link to="/buckets" className="text-neutral-400 hover:text-white">Back to buckets</Link></p>
      <PageHeader
        title={name}
        description={!data ? undefined : data.visibility === 'public' ? 'Public: anyone with the link can open the files.' : 'Private: files open only with a link that expires.'}
        action={<Button onClick={() => picker.current?.click()}>Upload files</Button>}
      />
      <input ref={picker} type="file" multiple hidden aria-label="Files" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void upload(files); }} />
      <ErrorText message={error} />
      {note && <p role="status" className="mb-6 bg-white px-4 py-3 text-sm text-black">{note}</p>}

      {jobs.length > 0 && (
        <ul className="mb-8 border border-neutral-800" aria-label="Uploads">
          {jobs.map((j) => (
            <li key={j.id} className="border-b border-neutral-900 px-4 py-3 text-sm last:border-b-0">
              <p className="flex justify-between gap-4"><span className="min-w-0 truncate">{j.name}</span><span className="shrink-0 tabular-nums text-neutral-400">{j.error ? <button type="button" onClick={() => setJobs(jobs.filter((x) => x.id !== j.id))} className={text}>Close</button> : j.percent === 100 ? 'Storing…' : `${j.percent}%`}</span></p>
              {j.error ? <p role="alert" className="mt-1">⚠ {j.error}</p> : <div className="mt-2 h-1 bg-neutral-800"><div className="h-full bg-white" style={{ width: `${j.percent}%` }} /></div>}
            </li>
          ))}
        </ul>
      )}

      <nav aria-label="Folder" className="mb-3 flex flex-wrap gap-2 text-sm">
        <button type="button" onClick={() => open('')} className={crumbs.length ? text : ''}>{name}</button>
        {crumbs.map((c, i) => <span key={i} className="flex gap-2"><span className="text-neutral-600">/</span><button type="button" onClick={() => open(`${crumbs.slice(0, i + 1).join('/')}/`)} className={i < crumbs.length - 1 ? text : ''}>{c}</button></span>)}
      </nav>

      {empty && <div className="border border-dashed border-neutral-700 p-12 text-center text-sm text-neutral-400">Drop files here, or press "Upload files".</div>}
      {data && !empty && (
        <ul className="border-t border-neutral-800 text-sm">
          {data.folders.map((f) => <li key={f} className="border-b border-neutral-800"><button type="button" onClick={() => open(f)} className="w-full cursor-pointer py-3 text-left font-medium hover:bg-neutral-950">{f.slice(prefix.length)}</button></li>)}
          {data.files.map((f) => (
            <li key={f.key} className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-neutral-800 py-3">
              <span className="min-w-40 flex-1 break-all">{f.key.slice(prefix.length) || '(folder)'}</span>
              <span className="w-20 text-right tabular-nums text-neutral-400">{f.size ? formatBytes(f.size) : '0 B'}</span>
              <span className="hidden w-44 text-neutral-400 md:inline">{formatDate(f.changedAt)}</span>
              <span className="flex gap-4">
                <button type="button" disabled={busy} onClick={() => copy(f.key)} className={text}>Copy link</button>
                <button type="button" disabled={busy} onClick={() => download(f.key)} className={text}>Download</button>
                <button type="button" disabled={busy} onClick={() => { if (confirm(`Delete ${f.key}? This cannot be undone.`)) void run(async () => { await api(`${base}/files/${encode(f.key)}`, { method: 'DELETE' }); await load(); }); }} className={text}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {data?.next && <Button variant="outline" className="mt-6" disabled={busy} onClick={more}>Show more</Button>}

      {data && role !== 'editor' && (
        <div className="mt-14 flex flex-wrap gap-6 border-t border-neutral-800 pt-6 text-sm">
          <button type="button" disabled={busy} className={text} onClick={() => {
            const next = data.visibility === 'public' ? 'private' : 'public';
            if (confirm(next === 'public' ? 'Make this bucket public? Anyone who knows or guesses the name of a file can open it.' : 'Make this bucket private? Links you have given out stop working. Copies that browsers have kept can still open for about 5 minutes.')) void run(async () => { await api(base, { method: 'PATCH', body: { visibility: next } }); await load(); });
          }}>{data.visibility === 'public' ? 'Make private' : 'Make public'}</button>
          <button type="button" disabled={busy} className={text} onClick={() => { if (confirm(`Delete the bucket ${name}? It must be empty.`)) void run(async () => { await api(base, { method: 'DELETE' }); navigate('/buckets', { replace: true }); }); }}>Delete bucket</button>
        </div>
      )}
    </div>
  );
}
