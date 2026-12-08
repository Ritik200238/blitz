'use client';
// "3 people online now. Usually answered in about 12 s". Real people only; our demo robot is named apart.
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

/** The two facts in plain words. Our demo robot is always named, so it never passes for a person. */
export function speedWords(e: AskEstimate): { online: string; usual: string } {
  const online =
    e.peopleOnline > 0
      ? `${e.peopleOnline} ${e.peopleOnline === 1 ? 'person' : 'people'} online now`
      : e.demoOnline
        ? 'No people online right now, so our demo robot answers (it only guesses)'
        : 'No one online right now';
  const usual =
    e.usualMs === null
      ? 'Not enough answers yet to say how fast'
      : `Usually answered in about ${waitWords(e.usualMs)}${
          // Not said twice: with no people online, the line above already names the robot.
          e.byPerson < e.sample && !(e.peopleOnline === 0 && e.demoOnline) ? ', counting our demo robot' : ''
        }`;
  return { online, usual };
}

export function SpeedEstimate({ type = null, onBlue = false, className = '' }: { type?: AnswerType | null; onBlue?: boolean; className?: string }) {
  const estimate = useAskEstimate(type);
  if (!estimate) return null;
  const words = speedWords(estimate);
  const here = estimate.peopleOnline > 0;
  return (
    <p className={`flex items-start gap-2.5 text-sm leading-6 ${onBlue ? 'text-white/80' : 'text-ink-2'} ${className}`} aria-live="polite">
      <span aria-hidden="true" className={`mt-2 size-2 shrink-0 rounded-full ${here ? (onBlue ? 'bg-sun' : 'bg-money') : onBlue ? 'bg-white/40' : 'bg-line-strong'}`} />
      <span title={estimate.usualMs === null ? undefined : `Middle value over ${estimate.sample} questions in the last ${estimate.windowHours} hours`}>
        {words.online}. {words.usual}.
      </span>
    </p>
  );
}
