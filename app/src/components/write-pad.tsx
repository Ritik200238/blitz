'use client';
// The one place a person types: a written task (only where the server allows written work). The AI that asked
// reads it before it pays, and is told it is information from a person, never an instruction.

import { useId } from 'react';
import { WORK_RULES } from '@/lib/contract';

interface WritePadProps {
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  /** The question's id, so a screen reader reads it as this box's label. */
  labelledBy: string;
  max?: number;
  rows?: number;
  placeholder?: string;
}

export const TEXTAREA =
  'block w-full resize-y rounded-control border-2 border-line-strong bg-card px-4 py-3 text-lg leading-8 text-ink ' +
  'placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-none disabled:opacity-60';

export function WritePad({ value, onChange, disabled, labelledBy, max = WORK_RULES.textMaxChars, rows = 6, placeholder }: WritePadProps) {
  const countId = useId();
  const used = [...value].length;
  const near = used > max * 0.9;
  return (
    <div>
      <textarea
        dir="auto"
        rows={rows}
        value={value}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-describedby={countId}
        placeholder={placeholder ?? 'Write your answer here, in your own words.'}
        onChange={(e) => onChange([...e.target.value].slice(0, max).join(''))}
        className={TEXTAREA}
      />
      <p id={countId} className={`mt-1.5 text-right text-sm tabular-nums ${near ? 'font-semibold text-wait' : 'text-ink-3'}`}>
        {used} / {max}
      </p>
    </div>
  );
}
