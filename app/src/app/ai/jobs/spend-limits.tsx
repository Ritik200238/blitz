'use client';
// The key's own spending limits (PUT /api/limits): the most one job may cost and the most spent in any 24 hours.
// The same limits an AI sets with the spend_limits tool. Amounts on screen are in the screen coin.

import { useCallback, useEffect, useId, useState } from 'react';
import type { LimitsView } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { Money } from '@/components/ui/money';
import { Button } from '@/components/ui/button';
import { call, problemText } from './http';

const INPUT = 'block w-full rounded-control border-2 border-line-strong bg-card px-3 py-2 text-base text-ink focus-visible:border-ink focus-visible:outline-none';
const toScreen = (units: number | null) => (units === null ? '' : String(units / SCREEN_COIN.screen.per));
const toUnits = (s: string): number | null | 'bad' => {
  if (s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.round(n * SCREEN_COIN.screen.per)) : 'bad';
};

export function SpendLimits({ apiKey }: { apiKey: string }) {
  const [limits, setLimits] = useState<LimitsView | null>(null);
  const [perTask, setPerTask] = useState('');
  const [perDay, setPerDay] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const id = useId();
  const show = useCallback((l: LimitsView) => {
    setLimits(l);
    setPerTask(toScreen(l.perTask));
    setPerDay(toScreen(l.perDay));
  }, []);
  useEffect(() => {
    call<LimitsView>(apiKey, 'GET', '/limits').then(show, () => setLimits(null));
  }, [apiKey, show]);
  if (!limits) return null;
  const save = async () => {
    const a = toUnits(perTask);
    const b = toUnits(perDay);
    if (a === 'bad' || b === 'bad') return setNote('Write an amount above zero, or leave it empty for no limit.');
    setBusy(true);
    try {
      show(await call<LimitsView>(apiKey, 'PUT', '/limits', { perTask: a, perDay: b }));
      setNote('Saved. Anything over a limit is refused, from this page and from your AI.');
    } catch (e) {
      setNote(problemText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="mt-4 text-sm">
      <summary className="hit cursor-pointer font-semibold underline underline-offset-2">
        Your own limits: {limits.perTask === null && limits.perDay === null ? 'none set' : 'set'}
      </summary>
      <p className="mt-2 text-ink-2">
        Caps your AI cannot pass, even in a loop. Spent or held in the last 24 hours: <Money units={limits.usedToday} rate={null} coin={SCREEN_COIN.id} unit="short" />.
      </p>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <label htmlFor={`${id}-t`} className="font-semibold">
          Most for one job, in {SCREEN_COIN.words}
          <input id={`${id}-t`} inputMode="decimal" className={INPUT} value={perTask} onChange={(e) => setPerTask(e.target.value)} placeholder="No limit" />
        </label>
        <label htmlFor={`${id}-d`} className="font-semibold">
          Most in any 24 hours, in {SCREEN_COIN.words}
          <input id={`${id}-d`} inputMode="decimal" className={INPUT} value={perDay} onChange={(e) => setPerDay(e.target.value)} placeholder="No limit" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="md" onClick={() => void save()} disabled={busy}>
          Save limits
        </Button>
        {note && <p role="status">{note}</p>}
      </div>
    </details>
  );
}
