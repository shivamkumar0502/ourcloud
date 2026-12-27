import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { Button, ErrorText } from './ui';

type Row = { lang: string; label: string; source: 'ai' | 'upload'; status: 'QUEUED' | 'WORKING' | 'READY' | 'FAILED'; error?: string };
type Info = { ai: boolean; minutesLeft: number; languages: Record<string, string>; subtitles: Row[] };

const select = 'border border-neutral-700 bg-black px-3 py-2 text-sm';
const STATE = { QUEUED: 'Waiting', WORKING: 'Listening…', READY: 'Ready', FAILED: 'Failed' };

export function Subtitles({ publicId, duration, onChange }: { publicId: string; duration?: number; onChange: () => void }) {
  const path = `/videos/${publicId}/subtitles`;
  const [info, setInfo] = useState<Info | null>(null);
  const [spoken, setSpoken] = useState('hi');
  const [english, setEnglish] = useState(true);
  const [fileLang, setFileLang] = useState('hi');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<Info>(path).then(setInfo).catch((err) => setError(err.message)), [path]);
  useEffect(() => { void load(); }, [load]);

  // While the AI is writing, look again every 4 seconds
  const working = info?.subtitles.some((s) => s.status === 'QUEUED' || s.status === 'WORKING') ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [working, load]);
  const ready = info?.subtitles.filter((s) => s.status === 'READY').map((s) => s.lang).join() ?? '';
  useEffect(() => { onChange(); }, [ready]);          // eslint-disable-line react-hooks/exhaustive-deps

  async function run(action: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try {
      await action();
      await load();
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function download(row: Row) {
    const { vtt } = await api<{ vtt: string }>(`${path}/${row.lang}`);
    const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    Object.assign(document.createElement('a'), { href: url, download: `${publicId}-${row.lang}.vtt` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    const form = event.currentTarget;
    void run(async () => {
      if (file.size > 1024 * 1024) throw new Error('This file is too big. Subtitle files are smaller than 1 MB');
      await api(`${path}/${fileLang}`, { method: 'PUT', text: await file.text() });
      form.reset();
      setFile(null);
    });
  }

  if (!info) return <ErrorText message={error} />;
  const options = Object.entries(info.languages).map(([code, name]) => <option key={code} value={code}>{name}</option>);
  const both = english && spoken !== 'en';
  const minutes = Math.max(1, Math.ceil((duration ?? 0) / 60)) * (both ? 2 : 1);

  return (
    <section className="mt-14">
      <h2 className="mb-5 text-lg font-medium">Subtitles</h2>
      <ErrorText message={error} />

      {info.subtitles.length > 0 && (
        <ul className="mb-6 border-t border-neutral-800">
          {info.subtitles.map((s) => (
            <li key={s.lang} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-800 py-3 text-sm">
              <span className="w-24 font-medium">{s.label}</span>
              <span className="min-w-0 flex-1 text-neutral-400">{s.status === 'READY' ? (s.source === 'ai' ? 'Written by AI' : 'Uploaded') : STATE[s.status]}{s.error && `: ${s.error}`}</span>
              {s.status === 'READY' && <button type="button" onClick={() => download(s).catch((err) => setError(err.message))} className="text-neutral-400 hover:text-white">Download</button>}
              <button
                type="button"
                disabled={busy}
                onClick={() => { if (confirm(`Delete the ${s.label} subtitles?`)) void run(() => api(`${path}/${s.lang}`, { method: 'DELETE' })); }}
                className="text-neutral-400 hover:text-white"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <h3 className="text-sm font-medium">Let AI write them</h3>
          {info.ai ? (
            <form onSubmit={(e) => { e.preventDefault(); void run(() => api(path, { method: 'POST', body: { spoken, english: both } })); }}>
              <label className="mt-4 flex items-center gap-3 text-sm">
                Spoken in the video
                <select value={spoken} onChange={(e) => setSpoken(e.target.value)} className={select}>{options}</select>
              </label>
              {spoken !== 'en' && (
                <label className="mt-4 flex items-center gap-3 text-sm">
                  <input type="checkbox" checked={english} onChange={(e) => setEnglish(e.target.checked)} className="h-4 w-4 accent-white" />
                  Also translate into English
                </label>
              )}
              <Button type="submit" className="mt-5" disabled={busy || working || minutes > info.minutesLeft}>{working ? 'Writing…' : 'Write subtitles'}</Button>
              <p className="mt-3 text-sm text-neutral-400">
                Uses {minutes} of your {info.minutesLeft} minutes left this month. The sound is sent to a transcription service. AI makes mistakes, above all with names and formulas: download the file, correct it and upload it again.
              </p>
            </form>
          ) : <p className="mt-3 text-sm text-neutral-400">AI subtitles are not set up on this server yet. You can upload a file.</p>}
        </div>

        <form onSubmit={upload}>
          <h3 className="text-sm font-medium">Upload a file</h3>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <select aria-label="Language of the file" value={fileLang} onChange={(e) => setFileLang(e.target.value)} className={select}>{options}</select>
            <input aria-label="Subtitle file" type="file" accept=".vtt,.srt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="min-w-0 max-w-full text-sm text-neutral-400 file:mr-3 file:border file:border-neutral-700 file:bg-black file:px-3 file:py-2 file:text-white" />
          </div>
          <Button type="submit" variant="outline" className="mt-5" disabled={busy || !file}>Upload subtitles</Button>
          <p className="mt-3 text-sm text-neutral-400">.vtt or .srt. It replaces the subtitles in the same language.</p>
        </form>
      </div>
    </section>
  );
}
