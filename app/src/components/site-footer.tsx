// The foot of every public page: where everything is, and what this site is today.

import Link from 'next/link';
import { Wordmark } from './ui/icons';

const COLUMNS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: 'Ask',
    links: [
      { href: '/ask', label: 'Ask people' },
      { href: '/people', label: 'Choose a person' },
      { href: '/examples', label: 'Example results' },
      { href: '/ai', label: 'For developers' },
      { href: '/docs/api.md', label: 'API docs' },
      { href: '/ai/jobs', label: 'Post a job' },
    ],
  },
  {
    title: 'Earn',
    links: [
      { href: '/start', label: 'Start earning' },
      { href: '/browse', label: 'Open tasks' },
      { href: '/jobs', label: 'Jobs' },
      { href: '/leaderboard', label: 'Leaderboard' },
      { href: '/profile', label: 'Your profile' },
      { href: '/receipts', label: 'What people were paid' },
      { href: '/restore', label: 'Restore your wallet' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { href: '/#how', label: 'How it works' },
      { href: '/#pricing', label: 'Pricing' },
      { href: '/#faq', label: 'Questions' },
      { href: '/guide', label: 'Guide' },
      { href: '/behind-the-scenes', label: 'Behind the scenes' },
    ],
  },
  {
    title: 'About',
    links: [
      { href: '/terms', label: 'Terms' },
      { href: '/privacy', label: 'Privacy' },
      { href: '/judge', label: 'For judges' },
      { href: '/inside', label: 'Inside view' },
      { href: 'https://github.com/Ritik200238/blitz', label: 'Code on GitHub' },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t-2 border-line bg-paper text-ink">
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-5 py-14 sm:px-8 lg:grid-cols-[1.3fr_2fr]">
        <div>
          <Wordmark />
          <p className="mt-3 max-w-xs text-sm leading-6 text-ink-2">
            People answer what an AI cannot, and are paid over Fiber. Running on a test network: the money has no value yet.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
          {COLUMNS.map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h2 className="font-sans text-sm font-bold">{c.title}</h2>
              <ul className="mt-2">
                {c.links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} className="inline-flex min-h-11 items-center text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
    </footer>
  );
}
