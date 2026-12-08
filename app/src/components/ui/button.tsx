// One button, three weights. A screen gets exactly one `primary`; everything else is quieter.

import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode, Ref } from 'react';
import { Spinner } from './icons';

type Variant = 'primary' | 'secondary' | 'quiet';
type Size = 'lg' | 'md';

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-control text-center font-semibold select-none sm:whitespace-nowrap ' +
  'transition-[background-color,border-color,color,transform] duration-100 ease-out ' +
  'active:translate-y-px disabled:opacity-50 disabled:pointer-events-none aria-disabled:opacity-50 aria-disabled:pointer-events-none';

const VARIANT: Record<Variant, string> = {
  primary: 'border-2 border-ink bg-ink text-paper hover:bg-ink/85 shadow-[4px_4px_0_var(--stamp)]',
  secondary: 'border border-line-strong bg-card text-ink hover:bg-sunk',
  quiet: 'text-ink-2 hover:bg-sunk hover:text-ink',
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
