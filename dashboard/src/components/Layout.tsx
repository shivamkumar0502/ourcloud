import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { api } from '../api';
import type { Me } from '../api';
import { useAuth } from '../auth';
import { useUpload } from '../upload';
import { useBroadcast } from '../live/broadcast';
import { Logo } from './ui';

const links = [
  { to: '/dashboard', label: 'Overview', end: true, for: ['owner', 'admin', 'editor'] },
  { to: '/upload', label: 'Upload', end: false, for: ['owner', 'admin', 'editor'] },
  { to: '/videos', label: 'Videos', end: false, for: ['owner', 'admin', 'editor'] },
  { to: '/live', label: 'Live', end: false, for: ['owner', 'admin', 'editor'] },
  { to: '/buckets', label: 'Buckets', end: false, for: ['owner', 'admin', 'editor'] },
  { to: '/keys', label: 'API Keys', end: false, for: ['owner', 'admin'] },
  { to: '/webhooks', label: 'Webhooks', end: false, for: ['owner', 'admin'] },
  { to: '/team', label: 'Team', end: false, for: ['owner'] },
  { to: '/billing', label: 'Billing', end: false, for: ['owner'] },
];

// Shown on every other page while an upload is running, so nobody loses sight of it
function UploadStatus() {
  const { state, reset } = useUpload();
  const { pathname } = useLocation();
  if (state.phase === 'idle' || pathname === '/upload') return null;

  const percent = state.size ? Math.min(100, Math.floor((state.sent / state.size) * 100)) : 0;
  const text = {
    uploading: `Uploading ${percent}%`,
    paused: `Paused at ${percent}%`,
    processing: 'Processing…',
    ready: 'Ready to watch',
    failed: 'Processing failed',
  }[state.phase];

  return (
    <div className="fixed bottom-4 right-4 z-40 flex w-72 max-w-[calc(100vw-2rem)] items-start border border-neutral-600 bg-black">
    <Link to="/upload" className="min-w-0 flex-1 p-4 transition hover:bg-neutral-900">
      <p className="truncate text-sm font-medium">{state.fileName}</p>
      <p className="mt-1 text-xs tabular-nums text-neutral-400">{text}</p>
      {(state.phase === 'uploading' || state.phase === 'paused') && (
        <div className="mt-3 h-1 bg-neutral-800"><div className="h-full bg-white" style={{ width: `${percent}%` }} /></div>
      )}
    </Link>
    {(state.phase === 'ready' || state.phase === 'failed') && (
      <button onClick={reset} aria-label="Close" className="p-4 text-neutral-400 hover:text-white">✕</button>
    )}
    </div>
  );
}

// The class goes on while the teacher looks at other pages. He must not forget that.
function OnAir() {
  const { classId, sending } = useBroadcast();
  const { pathname } = useLocation();
  if (!sending || pathname === `/live/${classId}`) return null;
  return <Link to={`/live/${classId}`} className="mb-8 block bg-white px-4 py-3 text-sm font-medium text-black">You are live. Go back to your class</Link>;
}

// Shown until the email address is confirmed: without it, a forgotten password cannot be reset
function VerifyBanner({ email }: { email: string }) {
  const [note, setNote] = useState('');

  const send = () => api('/accounts/resend-verification', { method: 'POST' })
    .then(() => setNote('Sent. Open the link in the email.'))
    .catch((err) => setNote(err.message));
  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border border-neutral-700 px-4 py-3 text-sm">
      <p><span className="break-all font-medium">{email}</span> is not confirmed yet. If it is wrong, a password reset cannot reach you.</p>
      {note ? <p role="status" className="text-neutral-400">{note}</p> : <button onClick={send} className="underline underline-offset-4">Send the link</button>}
    </div>
  );
}

export function Layout() {
  const { session, logout } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { api<Me>('/accounts/me').then(setMe).catch(() => {}); }, [session?.token]);
  const role = me?.role ?? 'editor';                 // until we know: only what everybody may see

  return (
    <div className="min-h-screen md:flex">
      {/* A sidebar on computers, a bar at the top on phones */}
      <aside className="border-b border-neutral-800 px-4 pt-4 md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col md:border-b-0 md:border-r md:p-6">
        <div className="flex items-center justify-between">
          <Link to="/" aria-label="ourcloud home page"><Logo /></Link>
          <button onClick={logout} className="text-sm text-neutral-400 hover:text-white md:hidden">Log out</button>
        </div>

        <nav className="mt-4 flex gap-1 overflow-x-auto pb-3 md:mt-12 md:block md:space-y-1 md:overflow-visible md:pb-0">
          {links.filter((link) => link.for.includes(role)).map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                `block whitespace-nowrap px-3 py-2 text-sm transition ${isActive ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`
              }
            >
              {link.label}
            </NavLink>
          ))}
        </nav>

        <div className="mt-auto hidden border-t border-neutral-800 pt-5 md:block">
          <p className="text-xs text-neutral-400">Cloud name</p>
          <p className="mt-1 truncate font-mono text-sm">{session?.cloudName}</p>
          <button onClick={logout} className="mt-4 text-sm text-neutral-400 transition hover:text-white">Log out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-8 md:px-10 md:py-12">
        <div className="mx-auto max-w-5xl">
          <OnAir />
          {me && !me.emailVerified && <VerifyBanner email={me.email} />}
          <Outlet />
        </div>
      </main>
      <UploadStatus />
    </div>
  );
}
