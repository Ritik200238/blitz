'use client';
// The worker screens on a phone: where to go, under the thumb.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession } from '@/lib/session';

const ITEMS = [
  { href: '/tasks', label: 'Tasks', path: 'M5 7h14M5 12h14M5 17h9' },
  { href: '/earnings', label: 'Earnings', path: 'M12 4v16M16 7.5c-1-1-2.4-1.5-4-1.5-2.4 0-4 1.2-4 3s1.6 2.5 4 3 4 1.2 4 3-1.600 3-4 3c-1.600 0-3-.5-4-1.500' },
  { href: '/profile', label: 'Profile', path: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20c1.2-3.5 4-5 7-5s5.800 1.500 7 5' },
];

export function BottomBar() {
  const { worker } = useSession();
  const pathname = usePathname();
  // Before the check is passed there is nowhere else to go.
  if (worker?.testState !== 'passed') return null;
  return (
    <nav aria-label="Worker pages, bottom" className="sticky bottom-0 z-30 grid grid-cols-3 border-t-2 border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden">
      {ITEMS.map((i) => {
        const here = pathname === i.href;
        return (
          <Link key={i.href} href={i.href} aria-current={here ? 'page' : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-bold ${here ? 'text-brand' : 'text-ink-3'}`}>
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={i.path} />
            </svg>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
