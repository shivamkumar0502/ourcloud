import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import { formatDate } from '../format';
import { Button, Card, ErrorText, Input, PageHeader } from '../components/ui';

type TeamRole = 'admin' | 'editor';
type TeamInfo = {
  limit: number;
  mail: boolean;
  members: { id: string; email: string; role: TeamRole; since: string }[];
  invites: { id: string; email: string; role: TeamRole; expiresAt: string }[];
};
const select = 'border border-neutral-800 bg-black px-3 py-2.5 text-sm';
const roles = <><option value="editor">Editor</option><option value="admin">Admin</option></>;

export function Team() {
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<TeamRole>('editor');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<TeamInfo>('/team').then(setTeam).catch((err) => setError(err.message)), []);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<unknown>, done = '') {
    setError('');
    setNote('');
    setBusy(true);
    try {
      await action();
      await load();
      setNote(done);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function invite(event: FormEvent) {
    event.preventDefault();
    const sent = team?.mail ? `Invitation sent to ${email}.` : 'Email is not set up on this server, so the link is in the terminal of the gateway.';
    if (await run(() => api('/team/invites', { method: 'POST', body: { email, role } }), sent)) setEmail('');
  }

  const used = team ? team.members.length + team.invites.length : 0;
  const full = team !== null && used >= team.limit;

  return (
    <>
      <PageHeader title="Team" description="Let other people work on your videos, each with their own login." />
      <ErrorText message={error} />
      {note && <p role="status" className="mb-6 bg-white px-4 py-3 text-sm text-black">{note}</p>}

      <Card>
        <form onSubmit={invite} className="flex flex-wrap items-end gap-4">
          <div className="min-w-60 flex-1"><Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <label className="text-sm text-neutral-500">
            <span className="mb-2 block">Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value as TeamRole)} className={`${select} text-white`}>{roles}</select>
          </label>
          <Button type="submit" disabled={busy || full} className="py-3">Invite</Button>
        </form>
        <p className="mt-4 text-sm text-neutral-400">Editors upload, change and delete videos. Admins also manage API keys and webhooks. Only you see billing and the team.</p>
        {team && <p className="mt-2 text-sm text-neutral-400">{used} of {team.limit} places used.{full && <> <Link to="/billing" className="text-white underline underline-offset-4">Get a bigger plan</Link></>}</p>}
      </Card>

      {team && used > 0 && (
        <ul className="mt-10 border-t border-neutral-800">
          {team.members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-800 py-4 text-sm">
              <div className="min-w-0 flex-1">
                <p className="break-all font-medium">{m.email}</p>
                <p className="mt-1 text-neutral-400">Joined {formatDate(m.since)}</p>
              </div>
              <select aria-label={`Role of ${m.email}`} value={m.role} disabled={busy} onChange={(e) => run(() => api(`/team/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }))} className={select}>{roles}</select>
              <button type="button" disabled={busy} onClick={() => { if (confirm(`Remove ${m.email}? They are logged out at once. Their videos stay.`)) void run(() => api(`/team/${m.id}`, { method: 'DELETE' })); }} className="text-neutral-400 hover:text-white">Remove</button>
            </li>
          ))}
          {team.invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-800 py-4 text-sm">
              <div className="min-w-0 flex-1">
                <p className="break-all font-medium">{i.email}</p>
                <p className="mt-1 text-neutral-400">Invited as {i.role}, link works until {formatDate(i.expiresAt)}</p>
              </div>
              <button type="button" disabled={busy} onClick={() => run(() => api(`/team/invites/${i.id}`, { method: 'DELETE' }))} className="text-neutral-400 hover:text-white">Cancel invitation</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
