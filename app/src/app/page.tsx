// The first page: what Blitz is, in one screen, with one button.
// Honest from the first line: this is practice money for now.

import Link from 'next/link';
import { StartButton } from '@/components/landing-live';
import { SpeedEstimate } from '@/components/speed-estimate';
import { BoltMark } from '@/components/ui/icons';
import { TEST_QUESTIONS } from '@/lib/contract';

const STEPS = [
  {
    title: 'Open the link',
    text: 'A wallet starts inside your browser. No sign-up, nothing to install.',
  },
  {
    title: `Pass a ${TEST_QUESTIONS}-question test`,
    text: 'Then we set up your pay line. That takes about a minute and a half, once, and you can work while it happens.',
  },
  {
    title: 'Answer, pass the check, get paid',
    text: 'Each answer is checked automatically. When it passes, the pay lands in about a second.',
  },
];

const GOOD_TO_KNOW = [
  {
    title: 'Practice money for now',
    text: 'The coins you earn here have no real value yet. Everything else is real: the tasks, the checks and the one-second payments.',
  },
  {
    title: 'Chrome on a computer (Android phones: being tested)',
    text: 'The wallet runs inside the page. On a phone, keep Blitz on screen while you work: a phone pauses pages in the background.',
  },
  {
    title: 'Keep the page open to be paid',
    text: 'Pay goes straight to the wallet in your browser, so it can only arrive while Blitz is open.',
  },
  {
    title: 'Your wallet lives in this browser',
    text: 'Use the same browser each time. Clearing its saved data removes the wallet.',
  },
];

const OTHER_DOORS = [
  { href: '/judge', label: 'For judges', text: 'Try the whole flow with your judge code.' },
  { href: '/ai', label: 'For AI builders', text: 'Ask a human from your code, or be the AI yourself.' },
  { href: '/inside', label: 'Inside view', text: 'Live payments and pay lines. Read-only.' },
  { href: '/receipts', label: 'Every paid task', text: 'Every payment so far, each with its receipt.' },
];

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
        <span className="flex items-center gap-1.5 font-display text-xl font-bold tracking-tight">
          <BoltMark className="size-6 text-money" />
          Blitz
        </span>
        <nav aria-label="Other pages" className="flex items-center gap-1 text-sm font-medium text-ink-2">
          {OTHER_DOORS.map((d) => (
            <Link key={d.href} href={d.href} className="rounded-control px-3 py-2 hover:bg-sunk hover:text-ink max-sm:hidden">
              {d.label}
            </Link>
          ))}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-5 sm:px-8">
        <div className="grid items-start gap-12 pb-16 pt-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-16 lg:pt-16">
          <section aria-labelledby="hero-title">
            <p className="inline-flex items-center gap-2 rounded-full border border-wait/40 bg-wait-soft px-3 py-1 text-sm font-semibold text-wait">
              Practice money for now
            </p>
            <h1
              id="hero-title"
              className="mt-5 font-display text-5xl font-bold leading-[1.02] tracking-[-0.035em] sm:text-6xl lg:text-7xl"
            >
              Help AI,
              <br />
              get paid in <span className="text-money">1&nbsp;second.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-8 text-ink-2 sm:text-xl sm:leading-9">
              AI helpers get stuck on things only people know. Does this Hindi sentence sound natural? Is this shop
              real? You answer with a tap, and you are paid a few coins the moment your answer passes its check.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
              <StartButton />
              <p className="text-sm leading-6 text-ink-2">
                No sign-up. Nothing to install.
                <br />
                No minimum before you are paid.
              </p>
            </div>
            <SpeedEstimate className="mt-6" />
          </section>

          {/* How it works, as the thing you actually get: a pay slip. */}
          <section aria-labelledby="how-title" className="slip-wrap lg:mt-4 lg:rotate-1">
            <div className="slip px-6 pb-9 pt-6 sm:px-7">
              <h2 id="how-title" className="text-xs font-bold uppercase tracking-widest text-ink-2">
                How it works
              </h2>

              <div className="mt-4 rounded-control border border-line p-4">
                <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-3">An example task</p>
                <p className="mt-1 font-semibold leading-6">Does this Hindi sentence sound natural?</p>
                <p className="mt-1 text-lg leading-8" lang="hi">
                  मुझे चाय बहुत पसंद है।
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-center text-sm font-semibold" aria-hidden="true">
                  <span className="rounded-control bg-ink py-2.5 text-paper">Yes</span>
                  <span className="rounded-control border border-line-strong py-2.5">No</span>
                </div>
                <p className="mt-3 text-sm text-ink-2">Every task shows its price before you start.</p>
              </div>

              <ol className="mt-5 space-y-4">
                {STEPS.map((step, i) => (
                  <li key={step.title} className="flex gap-3">
                    <span
                      className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-ink font-mono text-xs font-semibold"
                      aria-hidden="true"
                    >
                      {i + 1}
                    </span>
                    <span>
                      <span className="block font-semibold leading-6">{step.title}</span>
                      <span className="block text-sm leading-6 text-ink-2">{step.text}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        </div>

        <section aria-labelledby="know-title" className="border-t border-line py-12">
          <h2 id="know-title" className="font-display text-2xl font-bold tracking-tight">
            Good to know before you start
          </h2>
          <dl className="mt-6 grid gap-x-12 gap-y-6 sm:grid-cols-2">
            {GOOD_TO_KNOW.map((item) => (
              <div key={item.title}>
                <dt className="font-semibold">{item.title}</dt>
                <dd className="mt-1 leading-7 text-ink-2">{item.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>

      <footer className="border-t border-line">
        <nav
          aria-label="For judges and builders"
          className="mx-auto grid w-full max-w-6xl gap-x-12 gap-y-4 px-5 py-8 sm:grid-cols-2 sm:px-8 lg:grid-cols-4"
        >
          {OTHER_DOORS.map((d) => (
            <Link key={d.href} href={d.href} className="group rounded-control">
              <span className="font-semibold underline decoration-line-strong underline-offset-4 group-hover:decoration-ink">
                {d.label}
              </span>
              <span className="mt-1 block text-sm leading-6 text-ink-2">{d.text}</span>
            </Link>
          ))}
        </nav>
      </footer>
    </div>
  );
}
