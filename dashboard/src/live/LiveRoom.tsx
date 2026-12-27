// The student's page: waiting room, the class with chat and polls, then the recording. Usually inside an <iframe>.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useParams } from 'react-router';
import { api, ApiError, playUrl } from '../api';
import { formatDate } from '../format';
import { Button, Input } from '../components/ui';
import { Chat, PollView, small } from './parts';
import { useRoom } from './room';
import type { Room } from './room';

const Player = lazy(() => import('../components/Player'));
const BEHIND_MS = 10_000;                                 // what the student still has to see when the teacher ends the class

const store = {
  read: (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } },
  write: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* blocked: asked again next time */ } },
};
function clientId() {
  let id = store.read('ourcloud.student');
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); store.write('ourcloud.student', id); }
  return id;
}

function Waiting({ startsAt }: { startsAt?: string | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = startsAt ? Math.floor((new Date(startsAt).getTime() - now) / 1000) : 0;
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(left / 3600);
  return (
    <Notice>
      {left > 0 ? (
        <>
          <p>The class begins {formatDate(startsAt ?? undefined)}</p>
          {hours < 24 && <p className="mt-3 text-4xl font-semibold tabular-nums">{hours > 0 && `${hours}:`}{two(Math.floor(left / 60) % 60)}:{two(left % 60)}</p>}
        </>
      ) : <p>The teacher will be here soon. The class begins by itself.</p>}
    </Notice>
  );
}
const Notice = ({ children }: { children: ReactNode }) => <div role="status" className="flex h-full min-h-40 flex-col items-center justify-center p-6 text-center">{children}</div>;

type Info = Pick<Room, 'title' | 'status' | 'startsAt' | 'recording'>;

export default function LiveRoom({ viewerOf, recording }: { viewerOf: (token: string) => string | undefined; recording: ReactNode }) {
  const { cloud = '', publicId = '' } = useParams();
  const [token] = useState(() => window.location.hash.slice(1));
  const link = { cloud, publicId, playToken: token || undefined };
  const base = playUrl(link, 'room').replace(/^\/api/, '');
  const viewer = viewerOf(token);
  const [id] = useState(clientId);
  const [name, setName] = useState(() => store.read('ourcloud.name'));
  const [joined, setJoined] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [plain, setPlain] = useState(false);              // the class was deleted: only the video is left
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [hand, setHand] = useState(false);

  const look = useCallback(() => api<Info>(base).then((i) => { setInfo(i); setError(''); }).catch((err) => {
    if (err instanceof ApiError && err.status === 404) setPlain(true);
    else setError(err.message);
  }), [base]);
  useEffect(() => { void look(); }, [look]);

  const me = { clientId: id, name: name.trim() };
  const { room, setRoom, problem, connected } = useRoom(joined ? `/api${base}/join` : null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(me) });

  // The teacher has ended the class: first show the last seconds
  const status = room?.status ?? info?.status;
  useEffect(() => {
    if (status !== 'ENDED') return;
    if (!room) { setOver(true); return; }
    const timer = setTimeout(() => setOver(true), BEHIND_MS);
    return () => clearTimeout(timer);
  }, [status, room !== null]);                            // eslint-disable-line react-hooks/exhaustive-deps
  const making = over && info?.recording !== 'ready' && info?.recording !== 'none';
  useEffect(() => {
    if (!making) return;
    void look();
    const timer = setInterval(look, 8000);
    return () => clearInterval(timer);
  }, [making, look]);

  const post = (path: string, body: object) => api(`${base}/${path}`, { method: 'POST', body: { ...me, ...body } });

  if (plain) return recording;
  if (error) return <main className="h-dvh bg-black"><Notice><p role="alert">{error}</p></Notice></main>;
  if (!info) return <main className="h-dvh bg-black" />;
  if (over) {
    if (info.recording === 'ready') return recording;
    return <main className="h-dvh bg-black"><Notice><p className="text-lg font-medium">The class is over</p><p className="mt-2 text-neutral-400">{info.recording === 'none' ? 'There is no recording.' : 'The recording is being prepared. It appears here by itself.'}</p></Notice></main>;
  }

  if (!joined) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-black p-6">
        <title>{info.title}</title>
        <form className="w-full max-w-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!name.trim()) return; store.write('ourcloud.name', name.trim()); setJoined(true); }}>
          <h1 className="mb-1 break-words text-xl font-semibold">{info.title}</h1>
          <p className="mb-5 text-sm text-neutral-400">{info.status === 'LIVE' ? 'The class is running.' : info.startsAt ? `Begins ${formatDate(info.startsAt)}` : 'The class has not begun yet.'}</p>
          <Input label="Your name" required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} hint="Everybody sees it in the chat. Your teacher also sees how long you attended." />
          <Button type="submit" className="mt-5 w-full py-3">Join the class</Button>
        </form>
      </main>
    );
  }
  if (problem) return <main className="h-dvh bg-black"><Notice><p role="alert">{problem}</p></Notice></main>;

  const live = room?.status === 'LIVE' || room?.status === 'ENDED';
  const vote = (option: number) => {
    setRoom((r) => r && { ...r, voted: option });
    post('vote', { pollId: room?.poll?.id, option }).catch((err) => { if (err instanceof ApiError && err.status !== 409) setRoom((r) => r && { ...r, voted: undefined }); });
  };
  const raise = () => { setHand(!hand); post('hand', { up: !hand }).catch(() => setHand(hand)); };

  return (
    <main className="flex h-dvh flex-col bg-black text-white min-[700px]:flex-row">
      <title>{info.title}</title>
      <div className="relative aspect-video max-h-[45dvh] w-full shrink-0 min-[700px]:aspect-auto min-[700px]:max-h-none min-[700px]:w-auto min-[700px]:min-w-0 min-[700px]:flex-1">
        {live ? (
          <Suspense fallback={null}><Player live fill autoPlay src={playUrl(link, 'master.m3u8')} watermark={viewer} /></Suspense>
        ) : <Waiting startsAt={room?.startsAt ?? info.startsAt} />}
        {live && room?.signal === false && <p role="status" className="absolute inset-x-0 top-0 bg-black/85 p-3 text-center text-sm">The teacher's connection is interrupted. The class goes on by itself.</p>}
      </div>
      <aside className="flex min-h-0 flex-1 flex-col border-neutral-800 max-[699px]:border-t min-[700px]:w-80 min-[700px]:flex-none min-[700px]:border-l">
        <header className="flex items-center justify-between gap-4 border-b border-neutral-800 px-4 py-3">
          <p className="min-w-0 truncate text-sm text-neutral-400">{!connected ? 'Connecting…' : `${room?.students ?? 0} ${room?.students === 1 ? 'student' : 'students'}`}</p>
          {room?.status === 'LIVE' && !room.muted && <button type="button" aria-pressed={hand} onClick={raise} className={hand ? 'cursor-pointer bg-white px-2 py-0.5 text-sm text-black' : small}>{hand ? 'Lower hand' : 'Raise hand'}</button>}
        </header>
        {room?.poll && (room.poll.open || room.poll.votes) && (
          <section aria-label="Poll" className="max-h-[50%] shrink-0 overflow-y-auto border-b border-neutral-800 p-4"><PollView poll={room.poll} voted={room.voted} onVote={room.poll.open ? vote : undefined} /></section>
        )}
        {room && <Chat messages={room.messages} onSend={(text) => post('messages', { text })} closed={room.muted ? 'You cannot write in this class any more.' : !room.chat ? 'The teacher has closed the chat.' : undefined} />}
      </aside>
    </main>
  );
}
