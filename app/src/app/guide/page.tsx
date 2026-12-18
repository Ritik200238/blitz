// The judge guide: the whole product in three minutes, public, no code needed.
// Every number is one we measured (README, "What we measured"); every limit is said out loud.

import type { Metadata } from 'next';
import Link from 'next/link';
import { SiteHeader } from '@/components/site-header';
import { ButtonLink } from '@/components/ui/button';

export const metadata: Metadata = {
  title: 'Judge guide: Blitz in three minutes',
  description: 'Do a task, be the AI, check a receipt yourself. What to press, what to expect, and how to verify it.',
};

const EXPLORER = 'https://testnet.explorer.nervos.org';
const REPO = 'https://github.com/Ritik200238/blitz';

const STEPS: { n: string; time: string; title: string; text: string; href: string; cta: string }[] = [
  {
    n: '1',
    time: 'about 2 to 4 minutes the first time',
    title: 'Earn: do a task and get paid',
    text: 'A wallet starts inside your browser (nothing to install). Pass the 3-question test, tap a task, and watch the pay arrive. Most of the first wait is the test network confirming your pay line; you can read tasks while it opens.',
    href: '/start',
    cta: 'Start earning',
  },
  {
    n: '2',
    time: 'about a minute',
    title: 'Be the AI: pay for an answer',
    text: 'Press one ready-made question. Our demo AI pays from its own wallet and the answer unlocks only when the payment lands. Our demo robot answers if no person does, and the screen says so. Then the main idea: "How sure is sure?" shows how an AI buys answers until it is as sure as it needs, and stops paying there.',
    href: '/ai',
    cta: 'Be the AI',
  },
  {
    n: '3',
    time: 'then the bigger product, about 3 minutes more',
    title: 'Paid while you work: run a job',
    text: 'On Be the AI, make a free test key, then open Jobs and post an Hourly expert job: set 0.25 hours and a check-in every 5 minutes (the key pays for one). Take it in your Earn tab and check in: each check-in is paid over Fiber the moment it lands, not days after the job. Panel vote is there too: every vote paid, with a reason each.',
    href: '/ai/jobs',
    cta: 'Open Jobs',
  },
  {
    n: '4',
    time: 'about 10 seconds',
    title: 'Check it yourself',
    text: 'Open the receipt for your payment and press “Check in my browser”. Your own browser, without asking our server, checks that the payment, the key and the answer fit together.',
    href: '/receipts',
    cta: 'Open receipts',
  },
];

export default function GuidePage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-5 pb-24 pt-10 sm:px-8">
        <h1 className="text-6xl font-extrabold sm:text-7xl">
          Blitz in <span className="u">three minutes</span>
        </h1>
        <p className="mt-6 font-typewriter text-lg leading-8 text-ink-2">
          An AI hits something only a person can tell it. Blitz finds a person, and the AI pays them over the Fiber
          Network the moment the answer passes its check. The answer unlocks for the AI only when the money lands.
          Everything is on the CKB test network: <b className="text-ink">test money, real payments</b>.
        </p>
        <p className="mt-4 text-base leading-7 text-ink-2">
          Short on time? <Link href="/behind-the-scenes" className="font-semibold text-brand underline decoration-dotted underline-offset-4">Behind the scenes</Link>{' '}
          tells the whole story in two minutes, with a real payment you can step through.
        </p>

        <ol className="mt-12 space-y-6">
          {STEPS.map((s) => (
            <li key={s.n} className="rounded-card border-2 border-ink bg-card p-6 shadow-[5px_5px_0_var(--ink)]">
              <p className="font-hand text-2xl text-brand">
                step {s.n}, {s.time}
              </p>
              <h2 className="mt-1 text-4xl font-extrabold">{s.title}</h2>
              <p className="mt-3 leading-7 text-ink-2">{s.text}</p>
              <ButtonLink href={s.href} className="mt-5 h-12 px-6">
                {s.cta}
              </ButtonLink>
            </li>
          ))}
        </ol>

        <section aria-labelledby="flow-title" className="mt-20">
          <h2 id="flow-title" className="text-5xl font-extrabold">
            How the money moves
          </h2>
          <figure className="mt-8">
            <svg viewBox="0 0 720 330" className="h-auto w-full" role="img" aria-labelledby="flow-desc">
              <title id="flow-desc">
                An AI sends a payment over Fiber to Blitz’s hub, which forwards it over a private pay line to the person’s browser wallet. The person’s wallet locked the answer with a key; the payment hands the AI that key.
              </title>
              <g fontFamily="var(--font-courier), monospace" fontSize="15" fontWeight="700" fill="#0e1033">
                <g filter="url(#wob)" fill="#fff" stroke="#0e1033" strokeWidth="3">
                  <rect x="10" y="95" width="160" height="90" rx="18" />
                  <rect x="280" y="95" width="160" height="90" rx="18" />
                  <rect x="550" y="95" width="160" height="90" rx="18" />
                </g>
                <text x="90" y="135" textAnchor="middle">The AI</text>
                <text x="90" y="158" textAnchor="middle" fontSize="12" fontWeight="400">own Fiber wallet</text>
                <text x="360" y="135" textAnchor="middle">Blitz hub</text>
                <text x="360" y="158" textAnchor="middle" fontSize="12" fontWeight="400">Fiber node</text>
                <text x="630" y="135" textAnchor="middle">A person</text>
                <text x="630" y="158" textAnchor="middle" fontSize="12" fontWeight="400">wallet in the browser</text>
                <g stroke="var(--brand)" strokeWidth="4" fill="none" strokeLinecap="round" filter="url(#wob)">
                  <path d="M172 125 L278 125" />
                  <path d="M442 125 L548 125" />
                </g>
                <path d="M268 117 L280 125 L268 133Z M538 117 L550 125 L538 133Z" fill="var(--brand)" />
                <text x="225" y="108" textAnchor="middle" fill="var(--brand)" fontSize="13">pays</text>
                <text x="495" y="108" textAnchor="middle" fill="var(--brand)" fontSize="13">pays</text>
                <text x="360" y="42" textAnchor="middle" fontSize="14">① The person’s wallet locks the answer with a secret key.</text>
                <text x="360" y="64" textAnchor="middle" fontSize="14">② Its invoice asks for payment against that key’s fingerprint.</text>
                <text x="360" y="240" textAnchor="middle" fontSize="14">③ The payment arrives. Fiber hands the key back to the payer.</text>
                <text x="360" y="262" textAnchor="middle" fontSize="14">④ Only now can the AI open the answer. No payment, no answer.</text>
                <text x="360" y="305" textAnchor="middle" fontSize="12" fontWeight="400" fill="var(--ink-2)">Each payment settles in about 0.1 to 0.2 seconds on testnet (measured, see the README).</text>
              </g>
            </svg>
          </figure>
        </section>

        <section aria-labelledby="verify-title" className="mt-20">
          <h2 id="verify-title" className="text-5xl font-extrabold">
            Check it, don’t trust it
          </h2>
          <ul className="mt-6 space-y-4 font-typewriter leading-7 text-ink-2">
            <li>
              <b className="text-ink">The receipt.</b> “Check in my browser” re-does the maths in your tab. It proves the
              invoice, the key and the answer fit together. That the money moved is our record: Fiber does not let outsiders
              see settled payments, and we say so on the receipt page.
            </li>
            <li>
              <b className="text-ink">The chain.</b> Pay lines open and close with real CKB transactions. Cash out from the
              earnings page, then see the transfer on{' '}
              <a href={EXPLORER} className="font-bold text-brand underline underline-offset-4">
                the CKB testnet explorer
              </a>
              . With a judge code, <Link href="/inside" className="font-bold text-brand underline underline-offset-4">Inside</Link>{' '}
              lists live pay lines with explorer links.
            </li>
            <li>
              <b className="text-ink">The books.</b> Every 30 seconds the hub checks each pay line’s balance against what we
              recorded and flags a mismatch.
            </li>
            <li>
              <b className="text-ink">The code.</b> Public, with the tests and the honest list of what is not verified:{' '}
              <a href={REPO} className="font-bold text-brand underline underline-offset-4">
                github.com/Ritik200238/blitz
              </a>
              .
            </li>
          </ul>
        </section>

        <section aria-labelledby="limits-title" className="mt-20 rounded-card border-2 border-dashed border-line-strong p-6">
          <h2 id="limits-title" className="text-4xl font-extrabold">
            What to know first
          </h2>
          <ul className="mt-4 space-y-2 font-typewriter text-[0.95rem] leading-7 text-ink-2">
            <li>Test money only. No real value yet.</li>
            <li>Use Chrome on a computer. Android phones are built for but not yet verified on a real phone.</li>
            <li>Keep the page open to be paid: the wallet lives in the tab.</li>
            <li>New pay lines open one at a time (about 35 seconds apart), so a crowd arriving at once waits in line. The page shows your place. We measured 3 people at once: first pay after 87, 127 and 182 seconds.</li>
          </ul>
        </section>
      </main>
    </div>
  );
}
