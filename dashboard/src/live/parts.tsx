import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Message, Poll } from './room';

export const small = 'cursor-pointer text-sm text-neutral-400 hover:text-white';
const field = 'min-w-0 flex-1 border border-neutral-700 bg-black px-3 py-2 text-sm text-white outline-none placeholder:text-neutral-500 focus:border-white';

type ChatProps = {
  messages: Message[];
  onSend: (text: string) => Promise<unknown>;
  closed?: string;                                       // why nobody can write
  onDelete?: (id: string) => void;                       // teacher only
  onMute?: (message: Message) => void;
};

export function Chat({ messages, onSend, closed, onDelete, onMute }: ChatProps) {
  const list = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  // Follow new messages, but not while somebody reads older ones
  useEffect(() => { if (atEnd && list.current) list.current.scrollTop = list.current.scrollHeight; }, [messages, atEnd]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const words = text.trim();
    if (!words) return;
    setText('');
    setError('');
    try { await onSend(words); setAtEnd(true); } catch (err) { setText(words); setError((err as Error).message); }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={list}
        role="log"
        aria-label="Chat"
        tabIndex={0}
        onScroll={(e) => { const l = e.currentTarget; setAtEnd(l.scrollHeight - l.scrollTop - l.clientHeight < 40); }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4 text-sm"
      >
        {messages.length === 0 && <p className="text-neutral-400">No messages yet.</p>}
        {messages.map((m) => (
          <div key={m.id} className="group">
            <p className="break-words leading-snug">
              <span className={m.fromTeacher ? 'mr-2 bg-white px-1.5 py-0.5 font-medium text-black' : 'mr-2 font-medium'}>{m.name}</span>
              <span className={m.fromTeacher ? '' : 'text-neutral-300'}>{m.text}</span>
            </p>
            {onDelete && (
              <p className="mt-0.5 flex flex-wrap gap-x-4 text-xs text-neutral-500">
                {m.viewer && <span>{m.viewer}</span>}
                <button type="button" onClick={() => onDelete(m.id)} className="cursor-pointer hover:text-white">Delete</button>
                {m.student && <button type="button" onClick={() => onMute?.(m)} className="cursor-pointer hover:text-white">Stop from writing</button>}
              </p>
            )}
          </div>
        ))}
      </div>
      {!atEnd && <button type="button" onClick={() => setAtEnd(true)} className="border-t border-neutral-800 py-2 text-sm">Newest messages</button>}
      {error && <p role="alert" className="px-4 pt-2 text-sm">⚠ {error}</p>}
      {closed ? <p className="border-t border-neutral-800 p-4 text-sm text-neutral-400">{closed}</p> : (
        <form onSubmit={send} className="flex gap-2 border-t border-neutral-800 p-3">
          <input aria-label="Message" placeholder="Write a message" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} className={field} />
          <button type="submit" disabled={!text.trim()} className="cursor-pointer bg-white px-3 text-sm font-medium text-black disabled:opacity-40">Send</button>
        </form>
      )}
    </div>
  );
}

// The answers of a poll. With votes: bars. With onVote: buttons.
export function PollView({ poll, voted, onVote }: { poll: Poll; voted?: number; onVote?: (option: number) => void }) {
  const total = poll.votes?.reduce((a, b) => a + b, 0) ?? 0;
  return (
    <div>
      <p className="break-words font-medium">{poll.question}</p>
      <ul className="mt-3 space-y-2 text-sm">
        {poll.options.map((option, i) => {
          const mark = [voted === i && 'your answer', poll.correct === i && 'correct'].filter(Boolean).join(', ');
          if (onVote && voted === undefined) {
            return <li key={i}><button type="button" onClick={() => onVote(i)} className="w-full cursor-pointer break-words border border-neutral-600 px-3 py-2 text-left hover:bg-white hover:text-black">{option}</button></li>;
          }
          const percent = total && poll.votes ? Math.round((poll.votes[i] / total) * 100) : 0;
          return (
            <li key={i}>
              <p className="flex justify-between gap-3"><span className="min-w-0 break-words">{poll.correct === i && '✓ '}{option}{mark && <span className="text-neutral-400"> ({mark})</span>}</span>{poll.votes && <span className="tabular-nums">{percent}%</span>}</p>
              {poll.votes && <div className="mt-1 h-1.5 bg-neutral-800"><div className="h-full bg-white transition-[width]" style={{ width: `${percent}%` }} /></div>}
            </li>
          );
        })}
      </ul>
      {poll.votes ? <p className="mt-3 text-sm text-neutral-400">{total} {total === 1 ? 'answer' : 'answers'}</p> : voted !== undefined && <p className="mt-3 text-sm text-neutral-400">You see the result when the teacher closes the poll.</p>}
    </div>
  );
}
