import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { formatDate } from '../format';
import { Button, Card, CodeBlock, ErrorText, Input, PageHeader, SecretLine } from '../components/ui';

type Hook = { id: string; url: string; events: string[] };
type Delivery = { id: string; event: string; video?: string; status: 'waiting' | 'sent' | 'failed'; attempts: number; answer?: string; createdAt: string; nextAt?: string };

const MEANING: Record<string, string> = {
  'video.ready': 'A video can be watched',
  'video.failed': 'A video could not be processed',
  'video.deleted': 'A video was deleted',
  'subtitles.ready': 'AI subtitles are finished',
  'live.started': 'A live class began',
  'live.ended': 'A live class is over',
};

const example = `import express from 'express';
import { verifyWebhook } from './sdk/index.js';

app.post('/ourcloud', express.raw({ type: '*/*' }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.headers['x-ourcloud-signature'], process.env.WEBHOOK_SECRET);
  } catch {
    return res.sendStatus(400);        // not from ourcloud
  }
  res.sendStatus(200);                 // answer within 10 seconds
  if (event.event === 'video.ready') markLectureReady(event.data.publicId);
});`;

function describe(d: Delivery) {
  if (d.status === 'sent') return `Delivered (${d.answer})`;
  if (d.status === 'failed') return `Given up after ${d.attempts} tries: ${d.answer}`;
  return d.attempts === 0 || !d.answer ? 'Sending…' : `Failed: ${d.answer}. Next try ${formatDate(d.nextAt)}`;
}

function HookRow({ hook, onDeleted, onError }: { hook: Hook; onDeleted: () => void; onError: (text: string) => void }) {
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => api<Delivery[]>(`/webhooks/${hook.id}/deliveries`).then(setDeliveries).catch((err) => onError(err.message)), [hook.id, onError]);
  useEffect(() => {
    if (!open) return;
    void load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [open, load]);

  const test = () => api(`/webhooks/${hook.id}/test`, { method: 'POST' }).then(() => { setOpen(true); return load(); }).catch((err) => onError(err.message));
  const remove = () => {
    if (confirm(`Delete this webhook? ${hook.url} will not hear from us any more.`)) api(`/webhooks/${hook.id}`, { method: 'DELETE' }).then(onDeleted).catch((err) => onError(err.message));
  };

  return (
    <li className="border-b border-neutral-800 py-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="break-all font-medium">{hook.url}</p>
          <p className="mt-1 text-sm text-neutral-400">{hook.events.join(', ')}</p>
        </div>
        <div className="flex gap-5 text-sm">
          <button type="button" onClick={test} className="hover:underline">Send a test</button>
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="text-neutral-400 hover:text-white">{open ? 'Hide messages' : 'Show messages'}</button>
          <button type="button" onClick={remove} className="text-neutral-400 hover:text-white">Delete</button>
        </div>
      </div>
      {open && (
        <div className="mt-4 overflow-x-auto">
          {deliveries.length === 0 ? <p className="text-sm text-neutral-400">Nothing was sent in the last 30 days.</p> : (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="text-neutral-400"><tr>{['Time', 'Event', 'Video', 'Result'].map((h) => <th key={h} className="py-2 pr-6 font-normal">{h}</th>)}</tr></thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id} className="border-t border-neutral-900 align-top">
                    <td className="whitespace-nowrap py-2 pr-6">{formatDate(d.createdAt)}</td>
                    <td className="py-2 pr-6">{d.event}</td>
                    <td className="max-w-48 truncate py-2 pr-6">{d.video ?? ''}</td>
                    <td className="py-2">{describe(d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </li>
  );
}

export function Webhooks() {
  const [events, setEvents] = useState<string[]>([]);
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [url, setUrl] = useState('');
  const [chosen, setChosen] = useState<string[]>(['video.ready', 'video.failed']);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<{ events: string[]; webhooks: Hook[] }>('/webhooks')
    .then((data) => { setEvents(data.events); setHooks(data.webhooks); })
    .catch((err) => setError(err.message)), []);
  useEffect(() => { void load(); }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const made = await api<{ secret: string }>('/webhooks', { method: 'POST', body: { url: url.trim(), events: chosen } });
      setSecret(made.secret);
      setUrl('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Webhooks" description="We tell your server when something happens, so it does not have to keep asking." />
      <ErrorText message={error} />

      {secret && (
        <div className="mb-10 border-2 border-white p-6">
          <p className="font-semibold">Save the secret now</p>
          <p className="mb-6 mt-1 text-sm text-neutral-400">Your server needs it to check that a message really comes from us. It will never be shown again.</p>
          <SecretLine label="WEBHOOK_SECRET" value={secret} />
          <Button className="mt-6" onClick={() => setSecret('')}>I've saved it</Button>
        </div>
      )}

      <Card>
        <form onSubmit={add}>
          <Input label="Address on your server" type="url" required placeholder="https://your-app.com/ourcloud" value={url} onChange={(e) => setUrl(e.target.value)} />
          <fieldset className="mt-6">
            <legend className="text-sm text-neutral-500">Tell me when</legend>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {events.map((name) => (
                <label key={name} className="flex items-center gap-3 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-white" checked={chosen.includes(name)} onChange={(e) => setChosen(e.target.checked ? [...chosen, name] : chosen.filter((c) => c !== name))} />
                  {MEANING[name] ?? name}
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" className="mt-6" disabled={busy || chosen.length === 0}>Add webhook</Button>
        </form>
      </Card>

      {hooks && hooks.length > 0 && <ul className="mt-10 border-t border-neutral-800">{hooks.map((h) => <HookRow key={h.id} hook={h} onDeleted={load} onError={setError} />)}</ul>}

      <section className="mt-12">
        <h2 className="text-lg font-medium">On your server</h2>
        <p className="mb-5 mt-2 max-w-2xl text-sm text-neutral-400">
          If your server does not answer with 200, we try again after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours. A message can arrive twice: its <code>id</code> stays the same.
        </p>
        <CodeBlock code={example} />
      </section>
    </>
  );
}
