// One button. A screen gets exactly one `primary` (`sun` on a dark background); everything else is quieter.
// The outline is drawn a little wobbly behind the label (.sk in globals.css), so the text itself stays sharp.

import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode, Ref } from 'react';
import { Spinner } from './icons';

type Variant = 'primary' | 'secondary' | 'quiet' | 'sun' | 'ghost';
type Size = 'lg' | 'md';

const BASE =
  'relative inline-flex items-center justify-center gap-2 rounded-full text-center font-bold select-none sm:whitespace-nowrap ' +
  'transition-[background-color,color,transform,box-shadow] duration-100 ease-out ' +
  "before:pointer-events-none before:absolute before:inset-0 before:rounded-full before:border-[2.6px] before:border-[var(--btn-line,transparent)] before:[filter:url(#wob)] before:content-[''] " +
  'active:translate-x-[3px] active:translate-y-[3px] disabled:opacity-50 disabled:pointer-events-none aria-disabled:opacity-50 aria-disabled:pointer-events-none';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-on-brand shadow-[5px_5px_0_var(--ink)] [--btn-line:var(--ink)] hover:bg-brand-deep active:shadow-[2px_2px_0_var(--ink)]',
  secondary: 'bg-card text-brand [--btn-line:var(--brand)] hover:bg-sunk',
  quiet: 'text-ink-2 hover:bg-sunk hover:text-ink',
  // The two below are for use on a dark background.
  sun: 'bg-sun text-ink shadow-[5px_5px_0_#fff] [--btn-line:#fff] hover:brightness-95 active:shadow-[2px_2px_0_#fff]',
  ghost: 'text-on-brand [--btn-line:rgb(255_255_255/0.75)] hover:bg-white/10',
};
// Both sizes clear the 44px touch target.
const SIZE: Record<Size, string> = {
  lg: 'h-13 px-6 text-base',
  md: 'h-11 px-4 text-sm',
};

export function buttonClass(variant: Variant = 'primary', size: Size = 'lg', extra = ''): string {
  return `${BASE} ${VARIANT[variant]} ${SIZE[size]} ${extra}`;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and blocks a second press. The label stays, so nothing jumps. */
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

export function Button({ variant, size, busy = false, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={buttonClass(variant, size, className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

interface ButtonLinkProps extends ComponentProps<typeof Link> {
  variant?: Variant;
  size?: Size;
}

export function ButtonLink({ variant, size, className = '', children, ...rest }: ButtonLinkProps) {
  return (
    <Link className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
