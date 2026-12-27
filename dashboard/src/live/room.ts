// Everything that happens in a class arrives here, for the teacher and for the students.
import { useEffect, useRef, useState } from 'react';

export type Message = { id: string; name: string; text: string; at: string; fromTeacher: boolean; student?: string; viewer?: string };
export type Poll = { id: string; question: string; options: string[]; open: boolean; votes?: number[]; correct?: number };
export type Hand = { student: string; name: string; viewer?: string; at?: number };
export type Room = {
  title: string; status: 'SCHEDULED' | 'LIVE' | 'ENDED'; startsAt?: string | null; startedAt?: string; chat: boolean; students: number; recording?: 'ready' | 'making' | 'none';
  messages: Message[]; poll: Poll | null; voted?: number; muted?: boolean | string[]; hands?: Hand[]; signal: boolean; refused?: string;
};
type Event =
  | ({ type: 'hello' } & Omit<Room, 'signal'>)
  | { type: 'message'; message: Message } | { type: 'message-deleted'; ids: string[] }
  | { type: 'poll'; poll: Poll } | { type: 'students'; n: number } | { type: 'signal'; ok: boolean }
  | { type: 'hand'; student: string; name: string; viewer?: string; up: boolean }
  | { type: 'status'; status: Room['status'] } | { type: 'recording' } | { type: 'refused'; text: string }
  | { type: 'muted'; muted: boolean }
  | { type: 'details'; title: string; startsAt?: string | null; chat: boolean };

export function apply(room: Room | null, event: Event): Room | null {
  if (event.type === 'hello') { const { type: _, ...rest } = event; return { ...rest, signal: true }; }
  if (!room) return room;
  switch (event.type) {
    case 'message': return room.messages.some((m) => m.id === event.message.id) ? room : { ...room, messages: [...room.messages, event.message].slice(-200) };
    case 'message-deleted': return { ...room, messages: room.messages.filter((m) => !event.ids.includes(m.id)) };
    case 'poll': return { ...room, poll: event.poll, voted: room.poll?.id === event.poll.id ? room.voted : undefined };
    case 'students': return { ...room, students: event.n };
    case 'signal': return { ...room, signal: event.ok };
    case 'status': return { ...room, status: event.status, signal: true, refused: undefined, startedAt: event.status === 'LIVE' ? room.startedAt ?? new Date().toISOString() : room.startedAt };
    case 'details': return { ...room, title: event.title, startsAt: event.startsAt, chat: event.chat };
    case 'muted': return { ...room, muted: event.muted };
    case 'refused': return { ...room, refused: event.text };
    case 'hand': {
      const others = (room.hands ?? []).filter((h) => h.student !== event.student);
      return { ...room, hands: event.up ? [...others, { student: event.student, name: event.name, viewer: event.viewer }] : others };
    }
    default: return room;
  }
}

// Reads the events, and connects again when the connection breaks
export function useRoom(url: string | null, request: RequestInit) {
  const [room, setRoom] = useState<Room | null>(null);
  const [problem, setProblem] = useState('');
  const [connected, setConnected] = useState(false);
  const latest = useRef(request);
  latest.current = request;

  useEffect(() => {
    if (!url) return;
    const stop = new AbortController();
    let tries = 0;
    const run = async () => {
      while (!stop.signal.aborted) {
        try {
          const res = await fetch(url, { ...latest.current, signal: stop.signal });
          if (!res.ok || !res.body) {
            const { error } = await res.json().catch(() => ({ error: '' }));
            if (res.status < 500 && res.status !== 429) return setProblem(error || 'You cannot join this class');
            throw new Error();
          }
          setProblem('');
          setConnected(true);
          tries = 0;
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let rest = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const parts = (rest + value).split('\n\n');
            rest = parts.pop() ?? '';
            for (const part of parts) if (part.startsWith('data: ')) { const event = JSON.parse(part.slice(6)) as Event; setRoom((r) => apply(r, event)); }
          }
        } catch { /* connect again below */ }
        if (stop.signal.aborted) return;
        setConnected(false);
        // Not all at the same moment: after a restart of the server a whole class comes back
        await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** tries++) * (0.5 + Math.random())));
      }
    };
    void run();
    return () => stop.abort();
  }, [url]);

  return { room, setRoom, problem, connected };
}
