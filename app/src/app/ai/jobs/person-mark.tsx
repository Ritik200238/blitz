'use client';
// Keep a person (ask them again) or block them from this AI's work, beside their handle on the jobs page.
// PUT /api/people/:id/mark; the marks are read once per key and shared by every row on the page.

import { useEffect, useState } from 'react';
import type { MarkRes, MarksRes, PersonMark as Mark } from '@/lib/contract';
import { call, Refused } from './http';

const SMALL = 'hit text-sm font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-ink disabled:opacity-50';

let cache: { key: string; marks: Promise<Map<string, Mark>> } | null = null;
const marksFor = (key: string) => {
  if (cache?.key !== key) {
    const marks = call<MarksRes>(key, 'GET', '/people/marks')
      .then((r) => new Map<string, Mark>([...r.favourites.map((p) => [p.id, 'favourite'] as const), ...r.blocked.map((id) => [id, 'blocked'] as const)]))
      .catch(() => new Map<string, Mark>());
    cache = { key, marks };
  }
  return cache.marks;
};

export function PersonMark({ apiKey, person }: { apiKey: string; person: string }) {
  const [mark, setMark] = useState<Mark | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void marksFor(apiKey).then((m) => live && setMark(m.get(person) ?? null));
    return () => {
      live = false;
    };
  }, [apiKey, person]);

  const set = async (next: Mark | null) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await call<MarkRes>(apiKey, 'PUT', `/people/${encodeURIComponent(person)}/mark`, { mark: next });
      setMark(r.mark);
      void marksFor(apiKey).then((m) => (r.mark === null ? m.delete(person) : m.set(person, r.mark)));
    } catch (e) {
      setProblem(e instanceof Refused ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (mark === undefined) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3">
      {mark === null ? (
        <>
          <button type="button" className={SMALL} disabled={busy} onClick={() => void set('favourite')} title="Keep this person: ask them again by their id">
            Keep
          </button>
          <button type="button" className={SMALL} disabled={busy} onClick={() => void set('blocked')} title="They no longer see or start any of your tasks">
            Block
          </button>
        </>
      ) : (
        <>
          <span className={`text-sm font-semibold ${mark === 'blocked' ? 'text-bad' : 'text-money'}`}>{mark === 'blocked' ? 'Blocked from your tasks' : 'Kept: ask them again by id'}</span>
          <button type="button" className={SMALL} disabled={busy} onClick={() => void set(null)}>
            Undo
          </button>
        </>
      )}
      {problem && (
        <span role="alert" className="text-sm text-bad">
          {problem}
        </span>
      )}
    </span>
  );
}
