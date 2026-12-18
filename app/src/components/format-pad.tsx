'use client';
// How a person answers an opinion format: stars, several options, an order, or a tap on a picture. Each reports
// one number (contract.ts), or null while the answer is not complete.

import { useEffect, useRef, useState } from 'react';
import { FORMAT_RULES, multiCode, rankCode, tapCode, tapPoint, type AnswerFormat } from '@/lib/contract';
import { imageUrl } from './charts';

interface Props {
  format: AnswerFormat;
  options: string[] | null;
  optionImages: (string | null)[] | null;
  image: string | null;
  value: number | null;
  onChange(value: number | null): void;
  disabled?: boolean;
  labelledBy: string;
}

const PICK = 'flex w-full min-h-14 items-center gap-3 rounded-control border px-4 py-2 text-left font-semibold disabled:opacity-50';
const picked = (on: boolean) => (on ? 'border-brand bg-brand text-on-brand' : 'border-transparent bg-sunk text-ink hover:bg-line');

const Thumb = ({ id }: { id: string | null | undefined }) => (id ? <img src={imageUrl(id)} alt="" className="size-16 shrink-0 rounded-control object-cover" /> : null);

export function FormatPad({ format, options, optionImages, image, value, onChange, disabled, labelledBy }: Props) {
  const [chosen, setChosen] = useState<number[]>([]);
  const labels = options ?? [];

  // A new task starts empty.
  useEffect(() => {
    if (value === null && format !== 'rank') setChosen([]);
  }, [value, format]);

  if (format === 'rating') {
    return (
      <div role="group" aria-labelledby={labelledBy} className="flex justify-between gap-1">
        {Array.from({ length: FORMAT_RULES.stars }, (_, i) => i + 1).map((n) => (
          <button key={n} type="button" disabled={disabled} aria-pressed={value === n} aria-label={`${n} of ${FORMAT_RULES.stars} stars`} onClick={() => onChange(n)} className={`h-16 flex-1 rounded-control text-3xl ${value !== null && n <= value ? 'bg-sun text-ink' : 'bg-sunk text-ink-3'}`}>
            ★
          </button>
        ))}
      </div>
    );
  }

  if (format === 'multi') {
    const toggle = (i: number) => {
      const next = chosen.includes(i) ? chosen.filter((x) => x !== i) : [...chosen, i];
      setChosen(next);
      onChange(next.length ? multiCode(next) : null);
    };
    return (
      <div role="group" aria-labelledby={labelledBy} className="grid gap-2">
        <p className="text-sm text-ink-3">Pick every one that applies.</p>
        {labels.map((l, i) => (
          <button key={i} type="button" disabled={disabled} aria-pressed={chosen.includes(i)} onClick={() => toggle(i)} className={`${PICK} ${picked(chosen.includes(i))}`}>
            <Thumb id={optionImages?.[i]} />
            <span className="min-w-0 break-words">{l}</span>
            <span aria-hidden="true" className="ml-auto text-xl">{chosen.includes(i) ? '✓' : ''}</span>
          </button>
        ))}
      </div>
    );
  }

  if (format === 'rank') {
    // Tap in order: first tap is the favourite. Tap a chosen one to take it out again.
    const tap = (i: number) => {
      const next = chosen.includes(i) ? chosen.filter((x) => x !== i) : [...chosen, i];
      setChosen(next);
      onChange(next.length === labels.length ? rankCode(next) : null);
    };
    return (
      <div role="group" aria-labelledby={labelledBy} className="grid gap-2">
        <p className="text-sm text-ink-3">Tap them in order, your favourite first.</p>
        {labels.map((l, i) => {
          const at = chosen.indexOf(i);
          return (
            <button key={i} type="button" disabled={disabled} aria-pressed={at >= 0} onClick={() => tap(i)} className={`${PICK} ${picked(at >= 0)}`}>
              <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full border-2 border-current text-sm">{at >= 0 ? at + 1 : ''}</span>
              <Thumb id={optionImages?.[i]} />
              <span className="min-w-0 break-words">{l}</span>
            </button>
          );
        })}
      </div>
    );
  }

  const point = value === null ? null : tapPoint(value);
  return (
    <div role="group" aria-labelledby={labelledBy}>
      <p className="mb-2 text-sm text-ink-3">Tap the spot on the picture.</p>
      <div className="relative overflow-hidden rounded-control border-2 border-line-strong">
        {image && (
          <button
            type="button"
            disabled={disabled}
            className="block w-full cursor-crosshair"
            aria-label="The picture: tap a spot, or press Enter to choose the middle"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              // A keyboard press has no position: it chooses the middle.
              const middle = e.clientX === 0 && e.clientY === 0;
              onChange(middle ? tapCode(0.5, 0.5) : tapCode((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height));
            }}
          >
            <img src={imageUrl(image)} alt="" className="block w-full" />
          </button>
        )}
        {point && <span aria-hidden="true" className="pointer-events-none absolute size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-white bg-brand shadow" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />}
      </div>
    </div>
  );
}

/** A picture shown for a few seconds, then taken away. */
export function Glance({ taskId, image, onSeen }: { taskId: string; image: string; onSeen(): void }) {
  const [state, setState] = useState<'before' | 'showing' | 'gone'>(() => (wasShown(taskId) ? 'gone' : 'before'));
  const [left, setLeft] = useState<number>(FORMAT_RULES.glanceSeconds);
  const seen = useRef(onSeen);
  seen.current = onSeen;
  const until = useRef(0);
  useEffect(() => {
    if (state === 'gone') seen.current();
    if (state !== 'showing') return;
    const t = setInterval(() => {
      const ms = until.current - Date.now();
      if (ms <= 0) setState('gone');
      else setLeft(Math.ceil(ms / 1000));
    }, 200);
    return () => clearInterval(t);
  }, [state]);

  const show = () => {
    markShown(taskId);
    until.current = Date.now() + FORMAT_RULES.glanceSeconds * 1000;
    setState('showing');
  };

  if (state === 'gone') return <p className="rounded-control bg-sunk p-4 font-semibold">The picture is gone. Answer from what you saw.</p>;
  return (
    <div className="rounded-control bg-sunk p-4">
      {state === 'before' ? (
        <>
          <p className="font-semibold">You will see a picture for {FORMAT_RULES.glanceSeconds} seconds, then a question about it.</p>
          {/* Loaded before the clock starts, so a slow connection does not eat the time. */}
          <img src={imageUrl(image)} alt="" className="hidden" />
          <button type="button" onClick={show} className="mt-3 min-h-12 rounded-full bg-brand px-5 font-bold text-on-brand">
            Show me
          </button>
        </>
      ) : (
        <>
          <p aria-live="polite" className="font-bold tabular-nums">{left} s</p>
          <img src={imageUrl(image)} alt="The picture to look at" className="mt-2 w-full rounded-control" />
        </>
      )}
    </div>
  );
}

const SHOWN = 'blitz.glance.';
function wasShown(taskId: string): boolean {
  try {
    return localStorage.getItem(SHOWN + taskId) !== null;
  } catch {
    return false;
  }
}
function markShown(taskId: string): void {
  try {
    localStorage.setItem(SHOWN + taskId, '1');
  } catch {
    /* storage blocked: it can be seen again after a reload */
  }
}
