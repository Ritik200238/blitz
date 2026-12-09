// A boxed message. The tone is always carried by an icon and words as well as colour,
// so it reads the same for people who do not see the colour.

import type { ReactNode } from 'react';
import { AlertIcon, CheckIcon, ClockIcon, InfoIcon } from './icons';

export type Tone = 'info' | 'wait' | 'good' | 'bad';

const BOX: Record<Tone, string> = {
  info: 'border-line-strong bg-card text-ink',
  wait: 'border-wait/40 bg-wait-soft text-ink',
  good: 'border-money/40 bg-money-soft text-ink',
  bad: 'border-bad/40 bg-bad-soft text-ink',
};
const ICON: Record<Tone, ReactNode> = {
  info: <InfoIcon className="mt-0.5 size-5 text-ink-2" />,
  wait: <ClockIcon className="mt-0.5 size-5 text-wait" />,
  good: <CheckIcon className="mt-0.5 size-5 text-money" />,
  bad: <AlertIcon className="mt-0.5 size-5 text-bad" />,
};

interface NoticeProps {
  tone?: Tone;
  title: string;
  children?: ReactNode;
  /** Buttons or links that fix or continue. */
  actions?: ReactNode;
  /** Errors interrupt a screen reader; everything else waits its turn. */
  live?: 'polite' | 'assertive' | 'off';
  className?: string;
}

export function Notice({ tone = 'info', title, children, actions, live, className = '' }: NoticeProps) {
  const announce = live ?? (tone === 'bad' ? 'assertive' : 'polite');
  return (
    <div
      className={`flex gap-3 rounded-card border-2 p-4 sm:p-5 ${BOX[tone]} ${className}`}
      role={announce === 'assertive' ? 'alert' : announce === 'polite' ? 'status' : undefined}
    >
      {ICON[tone]}
      <div className="min-w-0 flex-1">
        <p className="font-semibold leading-6">{title}</p>
        {children && <div className="mt-1 space-y-2 text-sm leading-6 text-ink-2">{children}</div>}
        {actions && <div className="mt-4 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}
