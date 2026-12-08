// The first page: what Blitz is, in one screen. An AI asks, a person answers, the money lands.
// Honest from the start: the money is test money for now, and the examples say they are examples.

import { priceWords, SCREEN_COIN } from '@/lib/format';
import Link from 'next/link';
import { StartButton } from '@/components/landing-live';
import { PhoneDemo } from '@/components/phone-demo';
import { SITE_LINKS, SiteHeader } from '@/components/site-header';
import { SpeedEstimate } from '@/components/speed-estimate';
import { ButtonLink } from '@/components/ui/button';
import { TEST_QUESTIONS } from '@/lib/contract';

// The prices are the ones this site really pays, in its test money.
const PHOTO_PAY = priceWords(SCREEN_COIN.prices.yes_no + SCREEN_COIN.photoFee);

/** Things an AI cannot find out by itself, from all over. Example questions. */
const ASKS: { q: string; lang?: string; who: string; pay: string }[] = [
  { q: 'Can a car get through this street?', who: 'Wrocław, photo', pay: PHOTO_PAY },
  { q: 'இந்த விளம்பரம் இயல்பாக இருக்கிறதா?', lang: 'ta', who: 'Chennai, Tamil speaker', pay: priceWords(SCREEN_COIN.prices.choice) },
  { q: 'What does 1 kg of rice cost at this shop today?', who: 'Lagos, photo and number', pay: priceWords(SCREEN_COIN.prices.number + SCREEN_COIN.photoFee) },
  { q: 'Is this reply polite enough to send a customer?', who: 'Nairobi, Swahili speaker', pay: priceWords(SCREEN_COIN.prices.yes_no) },
  { q: 'The agent wants to refund this order. Approve?', who: 'Anyone, 60 s to decide', pay: priceWords(SCREEN_COIN.prices.yes_no) },
];

const SWAP = [
  { title: 'Your answer is locked', text: 'Your wallet seals it before the AI can read it.' },
  { title: 'Paying opens it', text: 'The AI’s payment over Fiber is the key. No payment, no answer.' },
  { title: 'Check it yourself', text: 'Every receipt carries the proof, and your browser can test it.' },
];

const STEPS = [
  { title: 'Open the link', text: 'A wallet starts inside your browser. No sign-up, nothing to install.' },
  {
    title: `Pass a ${TEST_QUESTIONS}-question test`,
    text: 'Then we set up your pay line. That usually takes 1 to 4 minutes, once, and you can work while it happens.',
  },
  { title: 'Answer and get paid', text: 'Each answer is checked automatically. When it passes, the pay lands in about a second.' },
];

const GOOD_TO_KNOW = [
  {
    title: 'Test money for now',
    text: 'The coins you earn here have no real value yet. Everything else is real: the tasks, the checks and the payments.',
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
    text: 'Use the same browser each time. Clearing its saved data removes the wallet, so save the backup file on your earnings page.',
  },
];

const FOOTER_LINKS = [...SITE_LINKS, { href: '/inside', label: 'Inside view' }];

const H2 = 'text-balance text-4xl font-black leading-[1.02] tracking-tight sm:text-5xl';
const WRAP = 'mx-auto w-full max-w-[90rem] px-5 sm:px-10 lg:px-16';

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader wide />

      <main className="flex-1">
        <div className="on-blue overflow-hidden bg-brand text-on-brand">
          <div className={`${WRAP} grid items-center gap-14 pb-16 pt-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:pb-24 xl:grid-cols-[minmax(0,1fr)_28rem] lg:pt-10`}>
            <section aria-labelledby="hero-title">
              <h1 id="hero-title" className="text-[clamp(2.9rem,12vw,5.75rem)] font-black lg:text-[clamp(4rem,6.5vw,6.125rem)] leading-[0.98] tracking-[-0.035em]">
                <span className="block">AI asks.</span>
                <span className="block">You answer.</span>
                <span className="block">Paid in a second.</span>
              </h1>
              <p className="mt-8 max-w-xl text-xl leading-8 text-white/85">
                Computers can’t look out of a window or hear how a sentence sounds to you. When an AI needs that, it pays a person,
                anywhere in the world.
              </p>
              <div className="mt-9 flex flex-wrap gap-3">
                <StartButton />
                <ButtonLink href="/ai" variant="ghost" className="h-14 px-7 text-lg">
                  Try being the AI
                </ButtonLink>
              </div>
              <SpeedEstimate className="mt-7" onBlue />
            </section>
            <PhoneDemo />
          </div>
        </div>

        <section aria-labelledby="asks-title" className={`${WRAP} grid gap-10 py-20 lg:grid-cols-[24rem_minmax(0,1fr)] lg:gap-20`}>
          <div>
            <h2 id="asks-title" className={H2}>
              Things only a person can tell an AI
            </h2>
            <p className="mt-4 text-ink-3">Example questions, at our real task prices. Test money for now.</p>
          </div>
          <ul className="divide-y-2 divide-sunk">
            {ASKS.map((a) => (
              <li key={a.q} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 py-6 sm:grid-cols-[minmax(0,1fr)_14rem_8.5rem]">
                <span lang={a.lang} className="text-xl font-bold leading-snug sm:text-2xl">
                  {a.q}
                </span>
                <span className="text-ink-3 max-sm:order-last">{a.who}</span>
                <span className="whitespace-nowrap text-right text-xl font-black tabular-nums text-brand sm:text-2xl">{a.pay}</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="swap-title" className="bg-sunk">
          <div className={`${WRAP} py-20`}>
            <h2 id="swap-title" className={H2}>
              No payment, no answer
            </h2>
            <div className="mt-10 grid gap-8 md:grid-cols-3">
              {SWAP.map((s) => (
                <div key={s.title}>
                  <h3 className="text-2xl font-black tracking-tight">{s.title}</h3>
                  <p className="mt-2 text-lg leading-7 text-ink-2">{s.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="how-title" className={`${WRAP} py-20`}>
          <h2 id="how-title" className={H2}>
            Start earning in three steps
          </h2>
          <ol className="mt-10 grid gap-8 md:grid-cols-3">
            {STEPS.map((step) => (
              <li key={step.title} className="border-t-4 border-brand pt-5">
                <h3 className="text-2xl font-black tracking-tight">{step.title}</h3>
                <p className="mt-2 text-lg leading-7 text-ink-2">{step.text}</p>
              </li>
            ))}
          </ol>

          <h2 className="mt-20 text-2xl font-black tracking-tight">Good to know before you start</h2>
          <dl className="mt-6 grid gap-x-16 gap-y-6 sm:grid-cols-2">
            {GOOD_TO_KNOW.map((item) => (
              <div key={item.title}>
                <dt className="font-bold">{item.title}</dt>
                <dd className="mt-1 leading-7 text-ink-2">{item.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>

      <footer className="on-blue bg-ink text-white">
        <nav aria-label="All pages" className={`${WRAP} flex flex-wrap gap-x-8 gap-y-3 py-10 font-semibold`}>
          {FOOTER_LINKS.map((d) => (
            <Link key={d.href} href={d.href} className="rounded-control underline-offset-4 hover:underline">
              {d.label}
            </Link>
          ))}
        </nav>
      </footer>
    </div>
  );
}
