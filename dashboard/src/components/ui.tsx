import { useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import type { VideoStatus } from '../api';
import { formatBytes } from '../format';

// ---------- Logo ----------
// A play button cut into nine equal pieces. The five white ones are enough to play a video:
// exactly how ourcloud stores it. The files for other uses are in /brand.
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg viewBox="0 0 52 60" className="h-6 w-auto" aria-hidden="true">
        <path fill="currentColor" d="M0.95 1.65L0.95 18.35L15.42 10.00ZM0.95 21.65L0.95 38.35L15.42 30.00ZM0.95 41.65L0.95 58.35L15.42 50.00ZM16.37 11.65L16.37 28.35L1.90 20.00ZM16.37 31.65L16.37 48.35L1.90 40.00Z" />
        <path fill="currentColor" opacity=".5" d="M18.27 11.65L18.27 28.35L32.74 20.00ZM18.27 31.65L18.27 48.35L32.74 40.00ZM33.69 21.65L33.69 38.35L19.22 30.00ZM35.59 21.65L35.59 38.35L50.06 30.00Z" />
      </svg>
      <span className="text-xl font-[680] leading-none tracking-tight [font-stretch:116%]">ourcloud</span>
    </span>
  );
}

// ---------- Button: solid (white), outline, ghost ----------
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'solid' | 'outline' | 'ghost' };

export function Button({ variant = 'solid', className = '', ...props }: ButtonProps) {
  const styles = {
    solid: 'bg-white text-black hover:bg-neutral-300',
    outline: 'border border-neutral-700 text-white hover:border-white',
    ghost: 'text-neutral-400 hover:text-white',
  }[variant];
  return (
    <button
      className={`px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}
      {...props}
    />
  );
}

// A link that looks like a button (use it with <Link>)
export const linkButton = 'inline-block px-4 py-2 text-sm font-medium transition bg-white text-black hover:bg-neutral-300';
export const linkButtonOutline = 'inline-block px-4 py-2 text-sm font-medium transition border border-neutral-700 hover:border-white';

// ---------- Input with a label and an optional hint ----------
type InputProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode };

export function Input({ label, hint, ...props }: InputProps) {
  return (
    <label className="block">
      <span className="text-sm text-neutral-500">{label}</span>
      <input
        className="mt-2 w-full border border-neutral-800 bg-black px-3 py-2.5 text-white outline-none transition placeholder:text-neutral-700 focus:border-white"
        {...props}
      />
      {hint && <span className="mt-1.5 block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

// ---------- Layout pieces ----------
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`border border-neutral-800 p-6 ${className}`}>{children}</div>;
}

export function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-6 border-b border-neutral-800 pb-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight [font-stretch:112%]">{title}</h1>
        {description && <p className="mt-2 text-sm text-neutral-500">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ErrorText({ message }: { message: string }) {
  if (!message) return null;
  return <p role="alert" className="mb-6 border border-white px-3 py-2 text-sm">⚠ {message}</p>;
}

// ---------- How much of a limit is used ----------
export function UsageBar({ label, used, limit }: { label: string; used: number; limit: number }) {
  return (
    <div>
      <p className="flex justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-neutral-400">{used ? formatBytes(used) : '0 B'} of {formatBytes(limit)}</span>
      </p>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)} className="mt-2 h-1.5 bg-neutral-800">
        <div className="h-full bg-white" style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
      </div>
      {used >= limit * 0.8 && <p className="mt-2 text-sm">{used >= limit ? 'The limit is reached.' : 'Almost full.'} A bigger plan gives you more.</p>}
    </div>
  );
}

// ---------- Copy to clipboard ----------
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="shrink-0 text-sm text-neutral-500 transition hover:text-white"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? 'Copied ✓' : label}
    </button>
  );
}

// A value in monospace, with a copy button
export function SecretLine({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-sm text-neutral-500">{label}</p>
      <div className="mt-2 flex items-center gap-4 border border-neutral-800 bg-neutral-950 px-3 py-2.5">
        <code className="flex-1 break-all font-mono text-sm">{value}</code>
        <CopyButton text={value} />
      </div>
    </div>
  );
}

export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative border border-neutral-800 bg-neutral-950">
      <div className="absolute right-3 top-3">
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-4 pr-20 font-mono text-sm leading-relaxed text-neutral-300">{code}</pre>
    </div>
  );
}

// ---------- Video status, in black & white only ----------
export function StatusBadge({ status }: { status: VideoStatus }) {
  const styles: Record<VideoStatus, string> = {
    READY: 'bg-white text-black border-white',
    PROCESSING: 'border-neutral-500 text-neutral-200',
    UPLOADED: 'border-neutral-700 text-neutral-400',
    UPLOADING: 'border-neutral-700 text-neutral-400',
    FAILED: 'border-dashed border-white text-white',
  };
  const busy = status === 'PROCESSING' || status === 'UPLOADED' || status === 'UPLOADING';
  return (
    <span className={`inline-flex items-center gap-2 border px-2 py-0.5 font-mono text-xs ${styles[status]}`}>
      {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
      {status}
    </span>
  );
}

// ---------- The two-column screen used by Login and Signup ----------
export function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between border-r border-neutral-800 p-12 lg:flex">
        <Logo />
        <div>
          <p className="text-5xl font-semibold leading-tight tracking-tight">
            Upload once.
            <br />
            <span className="text-neutral-600">Stream everywhere.</span>
          </p>
          <p className="mt-6 max-w-sm text-sm text-neutral-500">
            {__OWN_NODES__ ? 'Chunked uploads, HLS in up to four qualities, erasure-coded storage across three zones. Built from scratch.' : 'Uploads that survive bad internet, live classes, and playback in up to four qualities.'}
          </p>
        </div>
        {__OWN_NODES__ && <p className="font-mono text-xs text-neutral-700">9 nodes · 3 zones · 5+4</p>}
      </div>
      <div className="flex items-center justify-center p-8">
        <div className="w-full max-w-sm">
          <div className="mb-10 lg:hidden">
            <Logo />
          </div>
          <h1 className="mb-8 text-2xl font-semibold tracking-tight">{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}