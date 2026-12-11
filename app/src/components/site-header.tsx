// The bar on top of every page that is not a worker screen: the name, and where else to go.

import Link from 'next/link';
import { Wordmark } from './ui/icons';

export const SITE_LINKS = [
  { href: '/start', label: 'Earn' },
  { href: '/ai', label: 'For AI builders' },
  { href: '/receipts', label: 'Receipts' },
  { href: '/guide', label: 'Guide' },
  { href: '/judge', label: 'For judges' },
];

/** `wide` matches the front page's width; elsewhere the bar sits closer to the page below it. */
export function SiteHeader({ wide = false }: { wide?: boolean }) {
  return (
    <>
    {/* Every page below this bar has <main id="main">. */}
    <a
      href="#main"
      className="sr-only rounded-control bg-sun px-4 py-2 font-bold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
    >
      Skip to the main part
    </a>
    <header className="border-b-2 border-line bg-paper text-ink">
      <div
        className={`mx-auto flex w-full items-center justify-between gap-4 px-5 ${wide ? 'max-w-[90rem] py-5 sm:px-10 lg:px-16' : 'max-w-5xl py-3 max-sm:py-1 sm:px-6'}`}
      >
        <Link href="/" className="inline-flex min-h-11 items-center rounded-control">
          <Wordmark />
        </Link>
        <nav aria-label="Pages" className="flex flex-wrap justify-end text-[0.8125rem] sm:gap-x-1 sm:text-sm">
          {SITE_LINKS.map((d) => (
            // 44px tall on a phone: the least a thumb can hit reliably.
            <Link key={d.href} href={d.href} className="rounded-full px-3 py-2 font-typewriter font-bold hover:bg-sunk max-sm:px-1.5 max-sm:py-3">
              {d.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
    </>
  );
}
