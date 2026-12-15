'use client';
// Small tags on a task: which language it needs, whether it needs a photo or being near a place, and for a
// sign-off, how long is left to decide.

import { useEffect, useState } from 'react';
import { JOB_PRESET_NAMES, LANGUAGES, TRUST_LEVELS, type TaskView } from '@/lib/contract';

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
    <span className={`tabular-nums ${left < 10 ? 'text-bad' : 'text-wait'} ${className}`}>
      {left === 0 ? 'time is up' : `${clockText(left)} left`}
    </span>
  );
}

/** "about 300 m", "about 2.4 km". The server rounds to 100 m. */
export function distanceText(metres: number): string {
  if (metres < 100) return 'under 100 m';
  return metres < 1000 ? `about ${metres} m` : `about ${(metres / 1000).toFixed(1)} km`;
}

/** `countdown={false}` where the screen already shows the time left elsewhere. */
export function TaskTags({ task, className = '', countdown = true }: { task: TaskView; className?: string; countdown?: boolean }) {
  const panel = task.panel;
  if (!panel && task.purpose !== 'signoff' && task.language === null && !task.photo && task.near === null && task.level === 1) return null;
  const earned = TRUST_LEVELS.find((l) => l.level === task.level && l.level > 1);
  const lang = task.language === null ? null : LANGUAGES[task.language];
  return (
    <span className={`flex flex-wrap items-center gap-2 ${className}`}>
      {panel && <span className="rounded-full bg-ink px-2.5 py-0.5 text-xs font-bold text-card">{JOB_PRESET_NAMES.panel_vote}</span>}
      {task.purpose === 'signoff' && (
        <span className="inline-flex items-center gap-2 rounded-full bg-bad-soft px-2.5 py-0.5 text-xs font-bold text-bad">
          Sign-off
          {countdown && task.expiresAt !== null && <Countdown at={task.expiresAt} />}
        </span>
      )}
      {earned && (
        <span className="rounded-full bg-money-soft px-2.5 py-0.5 text-xs font-bold text-money">
          {earned.name}: pays {earned.payTimes}×
        </span>
      )}
      {task.photo && <span className="rounded-full bg-brand px-2.5 py-0.5 text-xs font-bold text-on-brand">Photo</span>}
      {task.near && (
        <span className="rounded-full bg-money-soft px-2.5 py-0.5 text-xs font-bold text-money">
          Near you{task.near.distanceM === null ? '' : `, ${distanceText(task.near.distanceM)}`}
        </span>
      )}
      {lang && (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-wait-soft px-2.5 py-0.5 text-xs font-bold">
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
