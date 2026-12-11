'use client';
// "Buy until sure", shown: how sure the answers were after each person, against the target the AI set.
// Used live on "Be the AI" and on every receipt of such a question. Numbers come from our server's records
// (SureView): the page draws them, it never works anything out itself.

import { useEffect, useRef, useState } from 'react';
import type { SureView } from '@/lib/contract';

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The sentence under the chart: what happened, in plain words. */
function story(s: SureView, running: boolean): string {
  const last = s.steps.at(-1);
  const target = pct(s.need);
  if (!last) return `Nobody has answered yet. Target: ${target} sure, with up to ${s.maxPeople} people.`;
  const people = `${last.answers} ${last.answers === 1 ? 'person' : 'people'}`;
  const now = pct(s.confidence ?? last.confidence);
  if (running || s.reached === null) {
    return last.confidence >= s.need
      ? `${now} sure after ${people}. Target reached: stopping.`
      : `${now} sure after ${people}. Not ${target} yet, so more people are asked.`;
  }
  return s.reached
    ? `${now} sure after ${people}: the target was ${target}, so Blitz stopped there. Nobody else was asked or paid.`
    : `${now} sure after ${people}: ${target} was not reached before the budget or the time ran out. The AI got the best answer and was told plainly that it is not sure.`;
}

export function SureMeter({ sure, running = false }: { sure: SureView; running?: boolean }) {
  // Drawn at the width it really has, so its 12px labels stay 12px: a fixed drawing scaled down to a phone made
  // them about 8px. 440 until the page has measured it.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(440);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(([e]) => {
      const w = Math.round(e?.contentRect.width ?? 0);
      if (w > 0) setW(Math.max(240, Math.min(w, 720)));
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const H = 150;
  const left = 40;
  const right = 12;
  const top = 12;
  const bottom = 28;
  const slots = Math.max(sure.maxPeople, sure.steps.at(-1)?.answers ?? 1, 2);
  // Below 50% is not interesting for most questions; the axis starts lower only when an answer is that unsure.
  const lo = Math.min(0.5, Math.floor(Math.min(sure.need, ...sure.steps.map((s) => s.confidence)) * 10) / 10);
  const x = (n: number) => left + ((n - 1) / (slots - 1)) * (W - left - right);
  const y = (c: number) => top + ((1 - c) / (1 - lo)) * (H - top - bottom);
  const pts = sure.steps.map((s) => ({ n: s.answers, c: s.confidence }));
  const reached = sure.reached === true;
  const final = sure.reached !== null;

  return (
    <figure className="rounded-control border border-line-strong bg-card p-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-bold text-ink">How sure, after each person</span>
        <span className="tabular-nums text-ink-2">
          target <span className="font-bold text-ink">{pct(sure.need)}</span>
          {sure.confidence !== null && (
            <>
              {' · now '}
              <span className={`font-bold ${reached ? 'text-money' : final ? 'text-wait' : 'text-brand'}`}>{pct(sure.confidence)}</span>
            </>
          )}
        </span>
      </figcaption>
      <div ref={box} className="mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label={story(sure, running)}>
        {[lo, (lo + 1) / 2, 1].map((c) => (
          <g key={c}>
            <line x1={left} x2={W - right} y1={y(c)} y2={y(c)} className="stroke-line" strokeWidth={1} />
            <text x={left - 8} y={y(c) + 4} textAnchor="end" className="fill-ink-3 text-[12px] tabular-nums">{pct(c)}</text>
          </g>
        ))}
        <line x1={left} x2={W - right} y1={y(sure.need)} y2={y(sure.need)} className="stroke-ink" strokeWidth={1.5} strokeDasharray="5 4" />
        <text x={W - right} y={y(sure.need) + 16} textAnchor="end" className="fill-ink text-[12px] font-bold">target {pct(sure.need)}</text>
        {Array.from({ length: slots }, (_, i) => i + 1).map((n) => (
          <text key={n} x={x(n)} y={H - 8} textAnchor="middle" className={`text-[12px] tabular-nums ${n <= (pts.at(-1)?.n ?? 0) ? 'fill-ink' : 'fill-ink-3'}`}>{n}</text>
        ))}
        {pts.length > 1 && (
          <polyline points={pts.map((p) => `${x(p.n)},${y(p.c)}`).join(' ')} fill="none" className="stroke-brand" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        )}
        {pts.map((p, i) => {
          const isLast = i === pts.length - 1;
          return (
            <circle
              key={p.n}
              cx={x(p.n)} cy={y(p.c)} r={isLast ? 6 : 4}
              className={`${isLast && reached ? 'fill-sun' : 'fill-brand'} stroke-ink ${isLast && running ? 'motion-safe:animate-pulse' : ''}`}
              strokeWidth={isLast ? 2 : 1}
            />
          );
        })}
      </svg>
      </div>
      <p className="mt-1 text-sm text-ink-2">{story(sure, running)}</p>
      <p className="mt-1 text-xs text-ink-3">answers, in the order they came →</p>
    </figure>
  );
}
