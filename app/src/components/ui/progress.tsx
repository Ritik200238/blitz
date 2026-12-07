'use client';
// Progress bars for real waits. Two honest kinds:
//  - TimedBar: we know roughly how long this takes (measured in our tests), so the bar fills against
//    that, stops short of the end, and says so when it runs over. It never pretends to be done.
//  - BusyBar: we do not know how long. It only shows that work is going on.

import { useEffect, useState } from 'react';

/** Seconds since `since` (ms), ticking twice a second. */
export function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, (now - since) / 1000);
}

interface TimedBarProps {
  /** When this wait started (ms). */
  since: number;
  /** How long it usually takes, in seconds. */
  usualSeconds: number;
  label: string;
  tone?: 'ink' | 'wait';
}

export function TimedBar({ since, usualSeconds, label, tone = 'ink' }: TimedBarProps) {
  const elapsed = useElapsed(since);
  // Ease towards 95%: quick at first, never "finished" until the real thing reports in.
  const fraction = Math.min(0.95, 1 - Math.exp((-2.2 * elapsed) / usualSeconds));
  const percent = Math.round(fraction * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${label}: about ${Math.max(0, Math.round(usualSeconds - elapsed))} seconds left`}
      className="h-2 w-full overflow-hidden rounded-full bg-ink/10"
    >
      <div
        className={`h-full origin-left rounded-full transition-transform duration-500 ease-linear ${
          tone === 'wait' ? 'bg-wait' : 'bg-ink'
        }`}
        style={{ transform: `scaleX(${fraction})` }}
      />
    </div>
  );
}

export function BusyBar({ label }: { label: string }) {
  return (
    <div role="progressbar" aria-label={label} className="relative h-2 w-full overflow-hidden rounded-full bg-ink/10">
      {/* With motion off this sits still as a partial bar: still clearly "in progress". */}
      <div className="anim-slide absolute inset-y-0 left-0 w-1/4 rounded-full bg-ink" />
    </div>
  );
}

/** "12 s" counter next to a wait, and a plain note once it runs past the usual time. */
export function waitNote(elapsed: number, usualSeconds: number): string {
  if (elapsed > usualSeconds * 2.5) return 'This is taking much longer than usual. It is still working; keep this page open.';
  if (elapsed > usualSeconds * 1.3) return 'Taking a little longer than usual. Nothing for you to do.';
  return `Usually about ${usualSeconds} seconds.`;
}
