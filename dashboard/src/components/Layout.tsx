import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth';
import { useUpload } from '../upload';
import { Logo } from './ui';

const links = [
  { to: '/dashboard', label: 'Overview', end: true },
  { to: '/upload', label: 'Upload', end: false },
  { to: '/videos', label: 'Videos', end: false },
  { to: '/keys', label: 'API Keys', end: false },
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

export function Layout() {
  const { session, logout } = useAuth();

  return (
    <div className="min-h-screen md:flex">
      {/* A sidebar on computers, a bar at the top on phones */}
      <aside className="border-b border-neutral-800 px-4 pt-4 md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col md:border-b-0 md:border-r md:p-6">
        <div className="flex items-center justify-between">
          <Link to="/" aria-label="ourcloud home page"><Logo /></Link>
          <button onClick={logout} className="text-sm text-neutral-400 hover:text-white md:hidden">Log out</button>
        </div>

        <nav className="mt-4 flex gap-1 overflow-x-auto pb-3 md:mt-12 md:block md:space-y-1 md:overflow-visible md:pb-0">
          {links.map((link) => (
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
          <Outlet />
        </div>
      </main>
      <UploadStatus />
    </div>
  );
}
