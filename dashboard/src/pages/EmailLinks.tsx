import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api';
import { useAuth } from '../auth';
import { AuthShell, Button, ErrorText, Input } from '../components/ui';

// The pages behind the links in our emails. The token stands after # and is read once.
const tokenFromLink = () => window.location.hash.slice(1);
const link = 'text-white underline underline-offset-4';

// One form: send something, then show that it worked
function useSend() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  async function send(path: string, body: unknown) {
    setError('');
    setBusy(true);
    try {
      await api(path, { method: 'POST', body });
      setDone(true);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, done, send };
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const { error, busy, done, send } = useSend();
  return (
    <AuthShell title="Reset your password">
      {done ? (
        <p role="status" className="text-neutral-300">
          If <span className="break-all text-white">{email}</span> has an account, a link is on its way. It works for 1 hour. Look in the spam folder too.
        </p>
      ) : (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void send('/accounts/forgot-password', { email }); }} className="space-y-6">
          <Input label="Email" type="email" required autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <ErrorText message={error} />
          <Button type="submit" disabled={busy} className="w-full py-3">{busy ? 'Sending…' : 'Send the link'}</Button>
        </form>
      )}
      <p className="mt-8 text-sm"><Link to="/login" className={link}>Back to log in</Link></p>
    </AuthShell>
  );
}

export function ResetPassword() {
  const { logout } = useAuth();
  const [token] = useState(tokenFromLink);
  const [password, setPassword] = useState('');
  const { error, setError, busy, done, send } = useSend();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < 8) return setError('The password needs at least 8 characters');
    if (await send('/accounts/reset-password', { token, password })) logout();   // every old login has ended, this one too
  }

  return (
    <AuthShell title="Choose a new password">
      {done ? (
        <p role="status" className="text-neutral-300">Your password is changed, and every device is logged out. <Link to="/login" className={link}>Log in</Link></p>
      ) : (
        <form onSubmit={submit} className="space-y-6">
          <Input label="New password" type="password" required autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 8 characters" />
          <ErrorText message={error} />
          <Button type="submit" disabled={busy} className="w-full py-3">{busy ? 'Saving…' : 'Save password'}</Button>
        </form>
      )}
      {!done && <p className="mt-8 text-sm text-neutral-400">Link expired? <Link to="/forgot-password" className={link}>Get a new one</Link></p>}
    </AuthShell>
  );
}

export function VerifyEmail() {
  const { session } = useAuth();
  const [token] = useState(tokenFromLink);
  const { error, busy, done, send } = useSend();
  return (
    <AuthShell title="Confirm your email">
      {done ? (
        <p role="status" className="text-neutral-300">Your email is confirmed. <Link to={session ? '/dashboard' : '/login'} className={link}>{session ? 'Open dashboard' : 'Log in'}</Link></p>
      ) : (
        <>
          <ErrorText message={error} />
          {/* A button, because mail programs open links by themselves to check them, and that would use the link up */}
          <Button disabled={busy} onClick={() => send('/accounts/verify-email', { token })} className="w-full py-3">{busy ? 'Confirming…' : 'Confirm email'}</Button>
        </>
      )}
    </AuthShell>
  );
}

export function JoinTeam() {
  const { join } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(tokenFromLink);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await join(token, password);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Join the team">
      <form onSubmit={submit} className="space-y-6">
        <Input label="Choose a password" type="password" required minLength={8} autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 8 characters. You log in with the email that got this invitation." />
        <ErrorText message={error} />
        <Button type="submit" disabled={busy} className="w-full py-3">{busy ? 'Joining…' : 'Join'}</Button>
      </form>
    </AuthShell>
  );
}
