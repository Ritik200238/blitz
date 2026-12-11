'use client';
// The admin page. Only our team: it asks for the admin password and keeps it in this tab only
// (sessionStorage: gone when the tab closes, never in a cookie or the address).
import { useCallback, useEffect, useState } from 'react';
import type { AdminStatusRes } from '../inside/judge-api';
import { ApiFailure, BTN_DANGER, BTN_PRIMARY, BTN_SECOND, CARD, INPUT, LABEL, PILL, api, readAdminPassword, saveAdminPassword } from '../inside/client';
import { BudgetTab, CodesTab, FlagsTab } from './tabs-other';
import { TasksTab } from './tabs-tasks';
import { PhotosTab } from './tab-photos';
import { DisputesTab } from './tab-disputes';

type Tab = 'tasks' | 'codes' | 'flags' | 'photos' | 'disputes' | 'budget';
const TABS: [Tab, string][] = [['tasks', 'Tasks'], ['codes', 'Judge codes'], ['flags', 'Flags'], ['photos', 'Photos'], ['disputes', 'Disputes'], ['budget', 'Budget']];

export default function AdminPage() {
  // undefined = still looking in this tab's storage.
  const [password, setPassword] = useState<string | null | undefined>(undefined);
  const [typed, setTyped] = useState('');
  const [loginProblem, setLoginProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<AdminStatusRes | null>(null);
  const [tab, setTab] = useState<Tab>('tasks');
  const [problem, setProblem] = useState<string | null>(null);

  const signOut = useCallback((why: string | null) => {
    saveAdminPassword(null);
    setPassword(null);
    setStatus(null);
    setLoginProblem(why);
  }, []);

  const onProblem = useCallback((e: unknown) => {
    if (e instanceof ApiFailure && e.status === 401) signOut('The password was not accepted. Please type it again.');
    else setProblem(e instanceof ApiFailure ? e.message : 'Something went wrong. Please try again.');
  }, [signOut]);

  const tryPassword = useCallback(async (candidate: string, remember: boolean) => {
    setBusy(true);
    try {
      const s = await api<AdminStatusRes>('/admin/status', { adminPassword: candidate });
      if (remember) saveAdminPassword(candidate);
      setPassword(candidate);
      setStatus(s);
      setLoginProblem(null);
      setTyped('');
    } catch (e) {
      saveAdminPassword(null);
      setPassword(null);
      setLoginProblem(e instanceof ApiFailure && e.status === 401 ? 'Wrong password.' : e instanceof ApiFailure ? e.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const saved = readAdminPassword();
    if (saved) void tryPassword(saved, false);
    else setPassword(null);
  }, [tryPassword]);

  const refreshStatus = useCallback(async () => {
    if (!password) return;
    try { setStatus(await api<AdminStatusRes>('/admin/status', { adminPassword: password })); } catch (e) { onProblem(e); }
  }, [password, onProblem]);

  const setPaused = async (pause: boolean) => {
    if (!password) return;
    const ask = pause
      ? 'Pause the app? Workers get no new tasks and AIs cannot ask until you switch it back on.'
      : 'Switch the app back on? Workers will get tasks again.';
    if (!window.confirm(ask)) return;
    try { setStatus(await api<AdminStatusRes>(pause ? '/admin/pause' : '/admin/resume', { adminPassword: password }, { method: 'POST' })); setProblem(null); } catch (e) { onProblem(e); }
  };

  if (password === undefined) return <main className="mx-auto max-w-md px-5 py-16"><p className={`${CARD} text-ink-2`} role="status">Opening…</p></main>;

  if (password === null) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-5 px-5 py-10">
        <header>
          <h1 className="text-3xl font-black">Admin</h1>
        </header>
        <form className={`${CARD} flex flex-col gap-4`} onSubmit={(e) => { e.preventDefault(); if (typed) void tryPassword(typed, true); }}>
          {loginProblem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{loginProblem}</p>}
          <div>
            <label className={LABEL} htmlFor="admin-pw">Admin password</label>
            <input id="admin-pw" type="password" className={INPUT} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="current-password" autoFocus />
            <p className="mt-1 text-sm text-ink-3">Kept in this tab only. Closing the tab signs you out.</p>
          </div>
          <button type="submit" className={BTN_PRIMARY} disabled={busy || !typed}>{busy ? 'Checking…' : 'Sign in'}</button>
        </form>
        <p className="text-sm text-ink-3">Judges: this page is not for you. Use your judge link instead.</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-black">Admin</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/inside" className={BTN_SECOND}>Inside view</a>
          <button type="button" className={BTN_SECOND} onClick={() => signOut(null)}>Sign out</button>
        </div>
      </header>

      {status && (
        <section className={`${CARD} flex flex-wrap items-center justify-between gap-4 ${status.paused ? 'border-bad' : ''}`} aria-label="Pause switch">
          <div>
            <p className="flex items-center gap-2 font-semibold text-ink">
              <span className={`${PILL} ${status.paused ? 'bg-bad-soft text-bad' : 'bg-money-soft text-money'}`}>{status.paused ? 'PAUSED' : 'running'}</span>
              {status.paused ? 'The app is paused: no new tasks, no new questions.' : 'The app is running.'}
            </p>
            <p className="mt-1 text-sm text-ink-2">
              {status.workers} workers, {status.openTasks} open tasks, {status.flagged} flagged, {status.judgeCodes} judge codes
              {(status.refundsStuck ?? 0) > 0 && (
                <span className="font-semibold text-bad">
                  {' '}· {status.refundsStuck} force-closed refund{status.refundsStuck === 1 ? '' : 's'} need you (events: refund.failed, refund.blocked, refund.error)
                </span>
              )}
            </p>
          </div>
          {status.paused
            ? <button type="button" className={BTN_PRIMARY} onClick={() => void setPaused(false)}>Switch back on</button>
            : <button type="button" className={BTN_DANGER} onClick={() => void setPaused(true)}>Pause the app</button>}
        </section>
      )}

      {problem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{problem}</p>}

      <div role="tablist" aria-label="Admin sections" className="flex flex-wrap gap-2 border-b border-line pb-2">
        {TABS.map(([id, name]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id}
            className={`h-11 rounded-control px-4 text-sm font-semibold ${tab === id ? 'bg-brand text-on-brand' : 'text-ink-2 hover:bg-sunk'}`}
            onClick={() => { setTab(id); setProblem(null); void refreshStatus(); }}>
            {name}{id === 'flags' && status && status.flagged > 0 ? ` (${status.flagged})` : ''}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === 'tasks' && <TasksTab password={password} onProblem={onProblem} />}
        {tab === 'codes' && <CodesTab password={password} onProblem={onProblem} />}
        {tab === 'flags' && <FlagsTab password={password} onProblem={onProblem} />}
        {tab === 'photos' && <PhotosTab password={password} onProblem={onProblem} />}
        {tab === 'disputes' && <DisputesTab password={password} onProblem={onProblem} />}
        {tab === 'budget' && <BudgetTab password={password} onProblem={onProblem} />}
      </div>
    </main>
  );
}
