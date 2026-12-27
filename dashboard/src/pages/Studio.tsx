import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, embedUrl, loadSession, playUrl } from '../api';
import { useAuth } from '../auth';
import { formatDate, formatDuration } from '../format';
import { Button, CodeBlock, CopyButton, ErrorText, linkButton, PageHeader, SecretLine } from '../components/ui';
import { broadcast, canGoLive, canMix, canShareScreen, useBroadcast } from '../live/broadcast';
import { Chat, PollView, small } from '../live/parts';
import { useRoom } from '../live/room';
import type { Poll } from '../live/room';
import type { LiveClass } from './Live';

const Player = lazy(() => import('../components/Player'));

function Clock({ since }: { since?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = since ? Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000)) : 0;
  const two = (n: number) => String(n).padStart(2, '0');
  return <span className="tabular-nums">{s >= 3600 && `${Math.floor(s / 3600)}:`}{two(Math.floor(s / 60) % 60)}:{two(s % 60)}</span>;
}

function Preview({ stream }: { stream: MediaStream | null }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (video.current) video.current.srcObject = stream; }, [stream]);
  return stream
    ? <video ref={video} autoPlay muted playsInline aria-label="Your picture" className="aspect-video w-full border border-neutral-800 bg-black" />
    : <div className="flex aspect-video w-full items-center justify-center border border-neutral-800 p-6 text-center text-sm text-neutral-400">Turn on your camera or share your screen.</div>;
}

function PollMaker({ onAsk }: { onAsk: (poll: { question: string; options: string[]; correct?: number }) => Promise<unknown> }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [correct, setCorrect] = useState(-1);
  const input = 'w-full border border-neutral-800 bg-black px-3 py-2 text-sm outline-none placeholder:text-neutral-500 focus:border-white';

  async function ask(event: FormEvent) {
    event.preventDefault();
    const used = options.map((text, i) => ({ text: text.trim(), i })).filter((o) => o.text);
    const right = used.findIndex((o) => o.i === correct);
    await onAsk({ question, options: used.map((o) => o.text), ...(right >= 0 && { correct: right }) });
    setQuestion(''); setOptions(['', '']); setCorrect(-1);
  }
  return (
    <form onSubmit={(e) => { ask(e).catch(() => {}); }} className="space-y-3">
      <input aria-label="Question" placeholder="Question" required maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} className={input} />
      {options.map((o, i) => (
        <div key={i} className="flex items-center gap-3">
          <input type="radio" name="correct" aria-label={`Answer ${i + 1} is correct`} checked={correct === i} onChange={() => setCorrect(i)} onClick={() => { if (correct === i) setCorrect(-1); }} className="h-4 w-4 accent-white" />
          <input aria-label={`Answer ${i + 1}`} placeholder={`Answer ${i + 1}`} required={i < 2} maxLength={100} value={o} onChange={(e) => setOptions(options.map((x, n) => (n === i ? e.target.value : x)))} className={input} />
        </div>
      ))}
      <p className="text-sm text-neutral-400">Mark the correct answer if there is one. Students see it when you close the poll.</p>
      <div className="flex items-center gap-5">
        <Button type="submit">Ask the class</Button>
        {options.length < 6 && <button type="button" onClick={() => setOptions([...options, ''])} className={small}>Add an answer</button>}
      </div>
    </form>
  );
}

type Report = { students: { name: string; viewer?: string; seconds: number; firstAt: string; lastAt: string }[]; polls: Poll[] };
const cell = (value: string | number) => { const t = String(value); return `"${(/^[=+\-@\t]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };   // a name must not become a formula in Excel

function ReportView({ id, title }: { id: string; title: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<Report>(`/live/${id}/report`).then(setReport).catch((err) => setError(err.message)); }, [id]);
  if (!report) return <ErrorText message={error} />;

  function download() {
    const rows = [['Name', 'Name in the link', 'Minutes', 'Joined', 'Left'], ...report!.students.map((s) => [s.name, s.viewer ?? '', (s.seconds / 60).toFixed(1), formatDate(s.firstAt), formatDate(s.lastAt)])];
    const url = URL.createObjectURL(new Blob([`\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: `${title.replace(/[^\p{L}\p{N}]+/gu, '-')}-attendance.csv` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <section className="mt-12">
        <div className="mb-4 flex items-end justify-between gap-6"><h2 className="text-lg font-medium">Attendance</h2>{report.students.length > 0 && <button type="button" onClick={download} className={small}>Download for Excel</button>}</div>
        {report.students.length === 0 ? <p className="text-sm text-neutral-400">Nobody attended.</p> : (
          <div className="max-h-96 overflow-auto border border-neutral-800">
            <table className="w-full min-w-[480px] text-left text-sm">
              <thead className="sticky top-0 bg-black text-neutral-400"><tr>{['Name', 'Name in the link', 'Time in class', 'Joined'].map((h) => <th key={h} className="px-4 py-3 font-normal">{h}</th>)}</tr></thead>
              <tbody>{report.students.map((s, i) => <tr key={i} className="border-t border-neutral-900"><td className="px-4 py-2">{s.name}</td><td className="px-4 py-2">{s.viewer}</td><td className="px-4 py-2 tabular-nums">{formatDuration(s.seconds)}</td><td className="px-4 py-2">{formatDate(s.firstAt)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </section>
      {report.polls.length > 0 && <section className="mt-12"><h2 className="mb-4 text-lg font-medium">Polls</h2><div className="grid gap-8 sm:grid-cols-2">{report.polls.map((p) => <PollView key={p.id} poll={p} />)}</div></section>}
    </>
  );
}

export function Studio() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const cloud = session?.cloudName ?? '';
  const navigate = useNavigate();
  const on = useBroadcast();
  const [info, setInfo] = useState<LiveClass | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'chat' | 'poll' | 'hands'>('chat');
  const { room, connected } = useRoom(`/api/live/${id}/events`, { headers: { Authorization: `Bearer ${loadSession()?.token}` } });

  const load = useCallback(() => api<LiveClass>(`/live/${id}`).then(setInfo).catch((err) => setError(err.message)), [id]);
  const status = room?.status ?? info?.status;
  useEffect(() => { void load(); }, [load, status]);
  useEffect(() => { broadcast.open(id); }, [id]);
  // Ended from another device, or by the server
  useEffect(() => { if (status === 'ENDED' && broadcast.state.classId === id) broadcast.close(); }, [status, id]);
  const waiting = status === 'ENDED' && info?.recording === 'WAITING';
  useEffect(() => { if (!waiting) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [waiting, load]);

  async function run(action: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try { await action(); } catch (err) { setError((err as Error).message); throw err; } finally { setBusy(false); }
  }
  const act = (action: () => Promise<unknown>) => void run(action).catch(() => {});

  if (!info) return <><ErrorText message={error} />{!error && <p className="text-sm text-neutral-400">Loading…</p>}</>;

  const mine = on.classId === id;
  const other = !mine && on.sending;
  const sending = mine && on.sending;
  const link = `${embedUrl(cloud, id)}${info.playToken ? `#${info.playToken}` : ''}`;
  const frame = `<iframe src="${embedUrl(cloud, id)}" style="width:100%;height:80vh;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
  const signed = `import { createEmbedUrl } from './sdk/index.js';

// FIRST check that this student bought the course
const src = createEmbedUrl({
  appUrl: '${window.location.origin}',
  cloudName: '${cloud}',
  apiKey: process.env.READ_KEY,        // a "read" key
  apiSecret: process.env.READ_SECRET,
  publicId: '${id}',
  viewer: student.phone,               // the watermark, and who it is in your attendance list
  expiresInSeconds: 24 * 3600,
});
// then, in your page:  <iframe src={src} style="width:100%;height:80vh" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
  const toggle = (active: boolean) => (active ? 'solid' : 'outline') as 'solid' | 'outline';

  const share = (
    <section className="mt-12">
      <h2 className="text-lg font-medium">For your students</h2>
      {info.visibility === 'public' ? (
        <>
          <p className="mb-4 mt-2 max-w-2xl text-sm text-neutral-400">Send this link, or put the class on your website. The same link later plays the recording.</p>
          <SecretLine label="Link" value={link} />
          <div className="mt-5"><CodeBlock code={frame} /></div>
        </>
      ) : (
        <>
          <p className="mb-4 mt-2 max-w-2xl text-sm text-neutral-400">This class is private: your server creates a link for each student. The same link later plays the recording, until it expires. To look at the class yourself: <CopyButton label="copy your own 6-hour link" text={link} /></p>
          <CodeBlock code={signed} />
        </>
      )}
    </section>
  );

  if (status === 'ENDED') {
    return (
      <>
        <p className="mb-6 text-sm"><Link to="/live" className="text-neutral-400 hover:text-white">Back to live classes</Link></p>
        <PageHeader title={info.title} description={`${formatDate(info.startedAt)} to ${formatDate(info.endedAt)}`} action={info.recording === 'SAVED' ? <Link to={`/videos/${id}`} className={linkButton}>Open the recording</Link> : undefined} />
        <ErrorText message={error} />
        <p role="status" className="text-sm text-neutral-400">{info.recording === 'WAITING' ? 'The recording is being saved…' : info.recording === 'NONE' ? 'Nothing was recorded, because the class was shorter than 5 seconds.' : 'The recording is among your videos.'}</p>
        <ReportView id={id} title={info.title} />
        {share}
        <button type="button" disabled={busy} onClick={() => { if (confirm('Delete this class with its chat, polls and attendance? The recording stays among your videos.')) act(async () => { await api(`/live/${id}`, { method: 'DELETE' }); navigate('/live', { replace: true }); }); }} className={`mt-12 ${small}`}>Delete class</button>
      </>
    );
  }

  const live = status === 'LIVE';
  const hands = room?.hands ?? [];
  const tabs = [['chat', 'Chat'], ['poll', 'Poll'], ['hands', `Hands${hands.length ? ` (${hands.length})` : ''}`]] as const;
  const note = !sending ? '' : on.offline ? 'No connection. We keep trying, and the class goes on when it is back.' : on.slow ? 'Your internet is slow. If it stays like this, we send a smaller picture.' : '';

  return (
    <>
      <p className="mb-6 text-sm"><Link to="/live" className="text-neutral-400 hover:text-white">Back to live classes</Link></p>
      <PageHeader
        title={room?.title ?? info.title}
        description={live ? undefined : info.startsAt ? `Begins ${formatDate(info.startsAt)}` : 'Not started yet'}
        action={live ? <p className="flex items-center gap-4 text-sm"><span className="bg-white px-2 py-0.5 font-medium text-black">Live</span><Clock since={info.startedAt ?? room?.startedAt} /><span>{room?.students ?? 0} {room?.students === 1 ? 'student' : 'students'}</span></p> : undefined}
      />
      <ErrorText message={error || (mine ? on.error : '') || room?.refused || ''} />
      {note && <p role="status" className="mb-6 border border-white px-4 py-3 text-sm">{note}</p>}

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div>
          {live && !sending ? (
            <Suspense fallback={<div className="aspect-video border border-neutral-800" />}><Player live src={playUrl({ cloud, publicId: id, playToken: info.playToken }, 'master.m3u8')} /></Suspense>
          ) : <Preview stream={mine ? on.preview : null} />}

          {other ? <p className="mt-5 text-sm">You are live in another class. <Link to={`/live/${on.classId}`} className="underline underline-offset-4">End it first</Link></p> : !canGoLive ? (
            <p className="mt-5 text-sm text-neutral-400">This browser cannot send video from here. Open the dashboard with https:// in Chrome or Edge, or use OBS.</p>
          ) : (
            <div className="mt-5 flex flex-wrap gap-3">
              <Button variant={toggle(on.camera)} aria-pressed={on.camera} onClick={() => broadcast.setCamera(!on.camera)}>{on.camera ? 'Camera on' : 'Camera'}</Button>
              {canShareScreen && <Button variant={toggle(on.screen)} aria-pressed={on.screen} onClick={() => broadcast.setScreen(!on.screen)}>{on.screen ? 'Sharing screen' : 'Share screen'}</Button>}
              <Button variant={toggle(on.mic)} aria-pressed={on.mic} onClick={() => broadcast.setMic(!on.mic)}>{on.mic ? 'Microphone on' : 'Microphone'}</Button>
              <span className="flex-1" />
              {!sending && <Button disabled={!on.preview} onClick={() => { if (on.mic || confirm('Your microphone is off, so nobody will hear you. Go live anyway?')) broadcast.goLive(); }}>{live ? 'Continue the class here' : 'Go live'}</Button>}
              {live && <Button variant="outline" disabled={busy} onClick={() => { if (confirm('End the class for everybody? The recording is saved.')) act(() => (mine ? broadcast.end() : api(`/live/${id}/end`, { method: 'POST' }))); }}>End class</Button>}
            </div>
          )}
          <p className="mt-4 text-sm text-neutral-400">
            {sending && !live ? 'Starting. Students see you in a few seconds.' : sending ? 'Students see you about 10 seconds later. Keep this tab open.' : canMix ? 'With both on, your camera is shown small in the corner of your screen.' : 'If you share your screen, it replaces the camera. In Chrome and Edge you can show both.'}
          </p>
          <p className="mt-2 text-sm text-neutral-400">Your plan: up to {info.maxHours} {info.maxHours === 1 ? 'hour' : 'hours'} and {info.maxStudents} students in one class.</p>
        </div>

        <div className="flex h-[32rem] flex-col border border-neutral-800">
          <div role="tablist" className="flex border-b border-neutral-800">
            {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`flex-1 cursor-pointer px-3 py-3 text-sm ${tab === key ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`}>{label}</button>)}
          </div>
          {!connected && <p role="status" className="px-4 pt-3 text-sm text-neutral-400">Connecting…</p>}
          {tab === 'chat' && room && (
            <>
              <Chat
                messages={room.messages}
                onSend={(text) => api(`/live/${id}/messages`, { method: 'POST', body: { text } })}
                onDelete={(m) => act(() => api(`/live/${id}/messages/${m}`, { method: 'DELETE' }))}
                onMute={(m) => { if (confirm(`Stop ${m.name} from writing? All messages of this student disappear.`)) act(() => api(`/live/${id}/mute`, { method: 'POST', body: { student: m.student, muted: true } })); }}
              />
              <button type="button" onClick={() => act(() => api(`/live/${id}`, { method: 'PATCH', body: { chat: !room.chat } }))} className="cursor-pointer border-t border-neutral-800 py-2.5 text-sm text-neutral-400 hover:text-white">{room.chat ? 'Close the chat for students' : 'Open the chat for students'}</button>
            </>
          )}
          {tab === 'poll' && (
            <div className="space-y-6 overflow-y-auto p-4">
              {!live ? <p className="text-sm text-neutral-400">You can ask questions when the class is running.</p> : room?.poll?.open ? (
                <><PollView poll={room.poll} /><Button disabled={busy} onClick={() => act(() => api(`/live/${id}/polls/${room.poll?.id}/close`, { method: 'POST' }))}>Close and show the result</Button></>
              ) : <><PollMaker onAsk={(poll) => run(() => api(`/live/${id}/polls`, { method: 'POST', body: poll }))} />{room?.poll && <div className="border-t border-neutral-800 pt-6"><PollView poll={room.poll} /></div>}</>}
            </div>
          )}
          {tab === 'hands' && (
            <ul className="overflow-y-auto p-4 text-sm">
              {hands.length === 0 && <li className="text-neutral-400">No raised hands. Students can write their question in the chat.</li>}
              {hands.map((h) => <li key={h.student} className="flex items-center justify-between gap-4 py-2"><span className="min-w-0 break-words">{h.name}{h.viewer && <span className="text-neutral-400"> {h.viewer}</span>}</span><button type="button" onClick={() => act(() => api(`/live/${id}/hands/${encodeURIComponent(h.student)}`, { method: 'DELETE' }))} className={small}>Done</button></li>)}
            </ul>
          )}
        </div>
      </div>

      {share}
      {info.obs && (
        <details className="mt-12">
          <summary className="cursor-pointer text-lg font-medium">Teach with OBS instead</summary>
          <p className="mb-5 mt-3 max-w-2xl text-sm text-neutral-400">In OBS open Settings, then Stream, choose "Custom" and enter these two values. The class begins when you press "Start Streaming". End it here with "End class".</p>
          <div className="space-y-4"><SecretLine label="Server" value={info.obs.server} /><SecretLine label="Stream key (whoever has it can teach in your class)" value={info.obs.key} /></div>
        </details>
      )}
      {!live && <button type="button" disabled={busy || sending} onClick={() => { if (confirm('Delete this class?')) act(async () => { await api(`/live/${id}`, { method: 'DELETE' }); navigate('/live', { replace: true }); }); }} className={`mt-12 ${small}`}>Delete class</button>}
    </>
  );
}
