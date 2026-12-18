'use client';
// How a person answers. Only three shapes exist: yes or no, one of a few choices, or a number.
// There is deliberately no text box anywhere: free text can never be typed, so it can never be sent
// to an AI. Everything is a button. On a computer the same buttons have keys:
//   Y / N        yes or no
//   1 to 9       pick that choice
//   0-9 . ⌫ ↑ ↓  the number pad
// After a key, focus moves to the send button, so Enter sends.

import { useEffect, useRef, useState, type RefObject } from 'react';
import type { AnswerType, AnswerValue } from '@/lib/contract';
import { imageUrl } from './charts';
import { BackspaceIcon, MinusIcon, PlusIcon } from './ui/icons';

interface AnswerPadProps {
  type: AnswerType;
  options: string[] | null;
  /** null = nothing chosen yet. */
  value: AnswerValue | null;
  onChange(value: AnswerValue | null): void;
  disabled?: boolean;
  /** The screen's send button: focused after a key is used. */
  sendRef?: RefObject<HTMLButtonElement | null>;
  /** Names the group for screen readers (the question). */
  labelledBy: string;
  /** Words on the two yes/no buttons (a sign-off says Approve / Don't approve). The keys stay Y and N. */
  yesNoLabels?: [string, string];
  /** A choice with pictures: one per option, null for none. */
  optionImages?: (string | null)[] | null;
}

const MAX_DIGITS = 9;

const optionClass = (on: boolean) =>
  `flex w-full items-center gap-3 rounded-control border px-4 text-left font-semibold ` +
  `transition-[background-color,border-color,color,transform] duration-100 ease-out active:translate-y-px ` +
  `disabled:pointer-events-none disabled:opacity-50 ` +
  (on ? 'border-brand bg-brand text-on-brand' : 'border-transparent bg-sunk text-ink hover:bg-line');

const keyHint = (on: boolean) =>
  `ml-auto hidden rounded border px-1.5 py-0.5 font-mono text-xs font-normal md:inline ` +
  (on ? 'border-white/40 text-white/80' : 'border-line-strong text-ink-3');

export function AnswerPad({ type, options, value, onChange, disabled = false, sendRef, labelledBy, yesNoLabels = ['Yes', 'No'], optionImages }: AnswerPadProps) {
  // The number pad edits digits as text (so "0." and "12" can be built up one tap at a time)
  // and reports the result upward as a number. Screens give each question its own pad (a React key),
  // so this starts empty for every question.
  const [draft, setDraftText] = useState<string>(typeof value === 'number' && type === 'number' ? String(value) : '');

  const setDraft = (next: string) => {
    setDraftText(next);
    const n = next === '' || next === '.' ? null : Number(next);
    onChange(n !== null && Number.isFinite(n) ? n : null);
  };
  const pressDigit = (d: string) => {
    const cur = draft;
    if (d === '.') {
      if (cur.includes('.')) return;
      setDraft(cur === '' ? '0.' : `${cur}.`);
      return;
    }
    if (cur.replace('.', '').length >= MAX_DIGITS) return;
    setDraft(cur === '0' ? d : cur + d);
  };
  const backspace = () => setDraft(draft.slice(0, -1));
  const step = (by: number) => {
    const cur = draft === '' ? 0 : Number(draft);
    const next = Math.max(0, Math.round((cur + by) * 1e6) / 1e6);
    if (String(next).replace('.', '').length > MAX_DIGITS) return;
    setDraft(String(next));
  };

  // Keys. A document listener, because there is no input to hold focus.
  const handlers = useRef({ pressDigit, backspace, step });
  handlers.current = { pressDigit, backspace, step };
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      let used = false;
      if (type === 'yes_no') {
        if (key === 'y') (onChange(true), (used = true));
        else if (key === 'n') (onChange(false), (used = true));
      } else if (type === 'choice') {
        const index = Number(key) - 1;
        if (Number.isInteger(index) && index >= 0 && index < (options?.length ?? 0)) (onChange(index), (used = true));
      } else {
        if (/^[0-9.]$/.test(key)) (handlers.current.pressDigit(key), (used = true));
        else if (key === 'backspace' || key === 'delete') (handlers.current.backspace(), (used = true));
        else if (key === 'arrowup') (handlers.current.step(1), (used = true));
        else if (key === 'arrowdown') (handlers.current.step(-1), (used = true));
      }
      if (used) {
        e.preventDefault();
        // After the screen has redrawn: until then the send button is still disabled and cannot take focus.
        setTimeout(() => sendRef?.current?.focus({ preventScroll: true }), 0);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [type, options, onChange, disabled, sendRef]);

  if (type === 'yes_no') {
    return (
      <div role="group" aria-labelledby={labelledBy} className="grid grid-cols-2 gap-3">
        {[
          { label: yesNoLabels[0], v: true, key: 'Y' },
          { label: yesNoLabels[1], v: false, key: 'N' },
        ].map((o) => (
          <button
            key={o.label}
            type="button"
            disabled={disabled}
            aria-pressed={value === o.v}
            onClick={() => onChange(o.v)}
            className={`${optionClass(value === o.v)} h-16 text-lg`}
          >
            {o.label}
            <kbd className={keyHint(value === o.v)} aria-hidden="true">
              {o.key}
            </kbd>
          </button>
        ))}
      </div>
    );
  }

  if (type === 'choice') {
    return (
      <div role="group" aria-labelledby={labelledBy} className="grid gap-2">
        {(options ?? []).map((label, index) => (
          <button
            key={index}
            type="button"
            disabled={disabled}
            aria-pressed={value === index}
            onClick={() => onChange(index)}
            className={`${optionClass(value === index)} min-h-14 py-3 text-base`}
          >
            {optionImages?.[index] && <img src={imageUrl(optionImages[index]!)} alt="" className="size-20 shrink-0 rounded-control object-cover" />}
            <span className="min-w-0 break-words">{label}</span>
            {index < 9 && (
              <kbd className={keyHint(value === index)} aria-hidden="true">
                {index + 1}
              </kbd>
            )}
          </button>
        ))}
      </div>
    );
  }

  const shown = draft;
  const padKey =
    'grid h-13 place-items-center rounded-control bg-sunk tabular-nums text-xl font-semibold ' +
    'transition-[background-color,transform] duration-100 ease-out hover:bg-line active:translate-y-px ' +
    'disabled:pointer-events-none disabled:opacity-50';
  return (
    <div role="group" aria-labelledby={labelledBy} className="mx-auto w-full max-w-xs">
      <div className="flex items-stretch gap-2">
        <button type="button" disabled={disabled} onClick={() => step(-1)} className={`${padKey} w-13 shrink-0`} aria-label="One less">
          <MinusIcon />
        </button>
        <output
          aria-live="polite"
          aria-label="Your number"
          className="grid h-13 min-w-0 flex-1 place-items-center rounded-control border-2 border-line bg-card px-3 text-2xl font-semibold tabular-nums"
        >
          {shown === '' ? <span className="text-base font-normal text-ink-3">Tap a number</span> : shown}
        </output>
        <button type="button" disabled={disabled} onClick={() => step(1)} className={`${padKey} w-13 shrink-0`} aria-label="One more">
          <PlusIcon />
        </button>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((d) => (
          <button
            key={d}
            type="button"
            disabled={disabled}
            onClick={() => pressDigit(d)}
            className={padKey}
            aria-label={d === '.' ? 'Decimal point' : d}
          >
            {d}
          </button>
        ))}
        <button type="button" disabled={disabled || shown === ''} onClick={backspace} className={padKey} aria-label="Delete last digit">
          <BackspaceIcon />
        </button>
      </div>
    </div>
  );
}
