// The bar on top of every page that is not a worker screen: the name, and where else to go.

import Link from 'next/link';
import { ThemeToggle } from './theme-toggle';
import { Wordmark } from './ui/icons';

export const SITE_LINKS = [
  { href: '/ask', label: 'Ask people' },
  { href: '/start', label: 'Earn' },
  { href: '/people', label: 'People' },
  { href: '/ai', label: 'Developers' },
  { href: '/receipts', label: 'Receipts' },
];
/** Also in the phone menu, under the links above. */
const MORE_LINKS = [
  { href: '/browse', label: 'Open tasks' },
  { href: '/jobs', label: 'Jobs' },
  { href: '/examples', label: 'Example results' },
  { href: '/leaderboard', label: 'Leaderboard' },
  { href: '/#faq', label: 'Questions' },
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
        <div className="flex items-center gap-1">
          <nav aria-label="Pages" className="flex gap-1 text-sm max-md:hidden">
            {SITE_LINKS.map((d) => (
              <Link key={d.href} href={d.href} className="rounded-full px-3 py-2 font-semibold hover:bg-sunk">
                {d.label}
              </Link>
            ))}
          </nav>
          <ThemeToggle />
          {/* A plain disclosure: it works before any script has loaded. */}
          <details className="relative md:hidden">
            <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-full border-2 border-line-strong px-4 text-sm font-bold [&::-webkit-details-marker]:hidden">Menu</summary>
            <nav aria-label="Pages" className="absolute right-0 top-full z-40 mt-2 w-56 rounded-card border-2 border-ink bg-card p-2 shadow-lg">
              {[...SITE_LINKS, ...MORE_LINKS].map((d) => (
                <Link key={d.href} href={d.href} className="flex min-h-11 items-center rounded-control px-3 font-semibold hover:bg-sunk">
                  {d.label}
                </Link>
              ))}
            </nav>
          </details>
        </div>
      </div>
    </header>
    </>
  );
}
