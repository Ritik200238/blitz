// Our own small icon set (no icon package is installed, and nothing may load from another site).
// One weight everywhere: 1.75px strokes on a 24px grid. Icons are decoration unless a label is passed.

import type { ReactNode, SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'children'> & { label?: string };

function Svg({ label, children, className = 'size-5', ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      {...rest}
    >
      {children}
    </svg>
  );
}

export const CheckIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);
export const ArrowRightIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Svg>
);
export const ArrowLeftIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Svg>
);
export const ShieldIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3l7 3v5.5c0 4.2-2.8 7.6-7 9.5-4.2-1.9-7-5.3-7-9.5V6l7-3z" />
    <path d="M9 12l2.2 2.2L15 10.5" />
  </Svg>
);
export const ClockIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Svg>
);
export const AlertIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4l9 15.5H3L12 4z" />
    <path d="M12 10v4.5M12 17.2v.1" />
  </Svg>
);
export const InfoIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5.5M12 7.8v.1" />
  </Svg>
);
export const ReceiptIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 3.5h12v17l-3-1.8-3 1.8-3-1.8-3 1.8v-17z" />
    <path d="M9 8.5h6M9 12.5h6" />
  </Svg>
);
export const ExternalIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 01-1 1H6a1 1 0 01-1-1V8a1 1 0 011-1h4" />
  </Svg>
);
export const BackspaceIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 5.5h10a1.5 1.5 0 011.5 1.5v10a1.5 1.5 0 01-1.5 1.5H9L3 12l6-6.5z" />
    <path d="M12 9.5l5 5M17 9.5l-5 5" />
  </Svg>
);
export const MinusIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 12h12" />
  </Svg>
);
export const PlusIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 6v12M6 12h12" />
  </Svg>
);
export const PauseIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 6v12M15 6v12" />
  </Svg>
);
export const WalletIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7.5A2.5 2.5 0 016.5 5H17v3" />
    <path d="M4 7.5V17a2 2 0 002 2h13a1 1 0 001-1V9a1 1 0 00-1-1H6.5A2.5 2.5 0 014 7.5z" />
    <path d="M16 13.5h.1" />
  </Svg>
);

/** The brand mark: a bolt. "Blitz" is lightning; the product's point is speed. */
export function BoltMark({ className = 'size-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${className}`} aria-hidden="true">
      <path d="M13.6 2.5L5 13.4h5.3L9.4 21.5 19 9.9h-5.6l.2-7.4z" fill="currentColor" />
    </svg>
  );
}

/** The Blitz mark: a rubber-stamp seal with a bolt, the stamp that lands when a person is paid. */
export function LogoMark({ className = 'size-11', spin = false }: { className?: string; spin?: boolean }) {
  return (
    <svg viewBox="0 0 100 100" className={`shrink-0 ${spin ? 'seal-spin' : ''} ${className}`} aria-hidden="true">
      <defs>
        <path id="blitz-seal-ring" d="M50,50 m-36,0 a36,36 0 1,1 72,0 a36,36 0 1,1 -72,0" />
      </defs>
      <circle cx="50" cy="50" r="46" fill="none" stroke="var(--stamp)" strokeWidth="3" />
      <circle cx="50" cy="50" r="27" fill="none" stroke="var(--stamp)" strokeWidth="2" />
      <text fontFamily="var(--font-plex), ui-monospace, monospace" fontSize="10.5" fontWeight="600" fill="var(--stamp)" letterSpacing="2">
        <textPath href="#blitz-seal-ring">BLITZ · HUMAN LAYER · PAID IN 1s ·</textPath>
      </text>
      <path d="M54 32 L40 54 H49 L45 69 L61 46 H52 Z" fill="var(--stamp)" />
    </svg>
  );
}

export function Spinner({ className = 'size-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`anim-spin shrink-0 ${className}`} aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 00-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
