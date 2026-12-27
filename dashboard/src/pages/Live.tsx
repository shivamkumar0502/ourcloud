import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api';
import type { Visibility } from '../api';
import { formatDate } from '../format';
import { Button, Card, ErrorText, Input, PageHeader } from '../components/ui';

export type LiveClass = {
  id: string; title: string; visibility: Visibility; startsAt?: string | null; status: 'SCHEDULED' | 'LIVE' | 'ENDED'; startedAt?: string; endedAt?: string;
  recording?: 'WAITING' | 'SAVED' | 'NONE'; chat: boolean; peak: number; maxHours: number; maxStudents: number; playToken?: string; obs?: { server: string; key: string };
};

const when = (c: LiveClass) => (c.status === 'LIVE' ? `Began ${formatDate(c.startedAt)}` : c.status === 'ENDED' ? `${formatDate(c.startedAt)}, at most ${c.peak} ${c.peak === 1 ? 'student' : 'students'} at once` : c.startsAt ? `Begins ${formatDate(c.startsAt)}` : 'No time announced');

export function Live() {
  const navigate = useNavigate();
  const [data, setData] = useState<{ ready: boolean; classes: LiveClass[] } | null>(null);
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<{ ready: boolean; classes: LiveClass[] }>('/live').then(setData).catch((err) => setError(err.message)), []);
  useEffect(() => { void load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const made = await api<LiveClass>('/live', { method: 'POST', body: { title, visibility, ...(startsAt && { startsAt: new Date(startsAt).toISOString() }) } });
      navigate(`/live/${made.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const groups = [
    { name: 'Running now', rows: data?.classes.filter((c) => c.status === 'LIVE') ?? [] },
    { name: 'Planned', rows: data?.classes.filter((c) => c.status === 'SCHEDULED').sort((a, b) => (a.startsAt ?? '9').localeCompare(b.startsAt ?? '9')) ?? [] },
    { name: 'Finished', rows: data?.classes.filter((c) => c.status === 'ENDED') ?? [] },
  ];

  return (
    <>
      <PageHeader title="Live" description="Teach from your browser or from OBS. The recording becomes a video by itself." />
      <ErrorText message={error} />
      {data && !data.ready && <p role="status" className="mb-6 border border-neutral-700 px-4 py-3 text-sm">The live server is not running, so no class can begin at the moment. You can already plan classes.</p>}

      <Card>
        <form onSubmit={create}>
          <Input label="Title of the class" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <Input label="Beginning (if you want to announce it)" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            <label className="block text-sm">
              <span className="text-neutral-500">Who can watch</span>
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)} className="mt-2 w-full border border-neutral-800 bg-black px-3 py-3">
                <option value="public">Public: anyone with the link</option>
                <option value="private">Private: only links your server creates</option>
              </select>
            </label>
          </div>
          <Button type="submit" className="mt-6" disabled={busy}>Create class</Button>
        </form>
      </Card>

      {groups.filter((g) => g.rows.length).map((g) => (
        <section key={g.name} className="mt-12">
          <h2 className="mb-4 text-lg font-medium">{g.name}</h2>
          <ul className="border-t border-neutral-800">
            {g.rows.map((c) => (
              <li key={c.id} className="border-b border-neutral-800">
                <Link to={`/live/${c.id}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-4 hover:bg-neutral-950">
                  <span className="min-w-0 break-words font-medium">{c.title}</span>
                  <span className="text-sm text-neutral-400">{when(c)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
