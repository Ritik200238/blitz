'use client';
// Small tags on a task: which language it needs, and for a sign-off, how long is left to decide.

import { useEffect, useState } from 'react';
import { LANGUAGES, type TaskView } from '@/lib/contract';

/** Seconds left until `at`, ticking once a second; null when there is no end. */
export function useSecondsLeft(at: number | null): number | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (at === null) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at === null ? null : Math.max(0, Math.round((at - nowMs) / 1000));
}

export function clockText(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** "1:42 left to decide", in red once under 30 s. */
export function Countdown({ at, className = '' }: { at: number; className?: string }) {
  const left = useSecondsLeft(at) ?? 0;
  return (
    <span className={`font-mono tabular-nums ${left < 10 ? 'text-bad' : 'text-wait'} ${className}`}>
      {left === 0 ? 'time is up' : `${clockText(left)} left`}
    </span>
  );
}

/** `countdown={false}` where the screen already shows the time left elsewhere. */
export function TaskTags({ task, className = '', countdown = true }: { task: TaskView; className?: string; countdown?: boolean }) {
  if (task.purpose !== 'signoff' && task.language === null) return null;
  const lang = task.language === null ? null : LANGUAGES[task.language];
  return (
    <span className={`flex flex-wrap items-center gap-2 ${className}`}>
      {task.purpose === 'signoff' && (
        <span className="inline-flex items-center gap-1.5 border-2 border-stamp px-2 py-0.5 font-mono text-xs font-semibold uppercase tracking-wider text-stamp">
          Sign-off
          {countdown && task.expiresAt !== null && (
            <>
              <span aria-hidden="true">·</span>
              <Countdown at={task.expiresAt} className="normal-case tracking-normal" />
            </>
          )}
        </span>
      )}
      {lang && (
        <span className="inline-flex items-center gap-1.5 bg-tape/70 px-2 py-0.5 text-xs font-semibold">
          <span>{lang.name} speakers</span>
          {lang.native !== lang.name && (
            <span className="font-normal" lang={task.language ?? undefined}>
              {lang.native}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
