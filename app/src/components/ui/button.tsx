// One button. A screen gets exactly one `primary` (`sun` on blue); everything else is quieter.

import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode, Ref } from 'react';
import { Spinner } from './icons';

type Variant = 'primary' | 'secondary' | 'quiet' | 'sun' | 'ghost';
type Size = 'lg' | 'md';

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-full text-center font-bold select-none sm:whitespace-nowrap ' +
  'transition-[background-color,border-color,color,transform] duration-100 ease-out ' +
  'active:translate-y-px disabled:opacity-50 disabled:pointer-events-none aria-disabled:opacity-50 aria-disabled:pointer-events-none';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand-deep',
  secondary: 'bg-sunk text-ink hover:bg-line',
  quiet: 'text-ink-2 hover:bg-sunk hover:text-ink',
  // The two below are for use on the blue background.
  sun: 'bg-sun text-ink hover:brightness-95',
  ghost: 'text-on-brand ring-2 ring-inset ring-white/55 hover:bg-white/10',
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
