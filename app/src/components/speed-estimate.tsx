'use client';
// "3 people online now · usually answered in about 12 s". Real people only; our demo worker is named apart.
// From GET /api/ask/estimate (engine/src/flows/estimate.ts), refreshed every 15 s while the page is in view.

import { useEffect, useState } from 'react';
import type { AnswerType, AskEstimate } from '@/lib/contract';

const REFRESH_MS = 15_000;

export function useAskEstimate(type: AnswerType | null): AskEstimate | null {
  const [estimate, setEstimate] = useState<AskEstimate | null>(null);
  useEffect(() => {
    let on = true;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`/api/ask/estimate${type ? `?type=${type}` : ''}`, { cache: 'no-store' });
        if (res.ok && on) setEstimate((await res.json()) as AskEstimate);
      } catch {
        /* offline: keep the last numbers */
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [type]);
  return estimate;
}

/** 40 s, 3 min, 2 h: a wait in the unit a person would use. */
function waitWords(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 90) return `${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 90) return `${min} min`;
  return `${Math.round((min / 60) * 10) / 10} h`;
}

/** The two facts in plain words. */
export function speedWords(e: AskEstimate): { online: string; usual: string } {
  const online =
    e.peopleOnline > 0
      ? `${e.peopleOnline} ${e.peopleOnline === 1 ? 'person' : 'people'} online now`
      : e.demoOnline
        ? 'Nobody online now (our demo worker answers if nobody does)'
        : 'Nobody online right now';
  const usual =
    e.usualMs === null
      ? 'Not enough answers yet to say how fast'
      : `Usually answered in about ${waitWords(e.usualMs)}${e.byPerson < e.sample ? ' (some by our demo worker, when nobody else took it)' : ''}`;
  return { online, usual };
}

export function SpeedEstimate({ type = null, className = '' }: { type?: AnswerType | null; className?: string }) {
  const estimate = useAskEstimate(type);
  if (!estimate) return null;
  const words = speedWords(estimate);
  return (
    <p className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2 ${className}`} aria-live="polite">
      <span className="inline-flex items-center gap-2">
        <span
          aria-hidden="true"
          className={`size-2 rounded-full ${estimate.peopleOnline > 0 ? 'bg-money' : 'bg-line-strong'}`}
        />
        {words.online}
      </span>
      <span aria-hidden="true" className="text-ink-3">
        ·
      </span>
      <span title={estimate.usualMs === null ? undefined : `Middle value over ${estimate.sample} questions in the last ${estimate.windowHours} hours`}>
        {words.usual}
      </span>
    </p>
  );
}
