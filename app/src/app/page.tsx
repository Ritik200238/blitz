// The first page: what Blitz is, in one screen. An AI asks, a person answers, the money lands.
// Honest from the start: the money is test money for now, and the examples say they are examples.

import { priceWords, SCREEN_COIN } from '@/lib/format';
import Link from 'next/link';
import { StartButton } from '@/components/landing-live';
import { PhoneDemo } from '@/components/phone-demo';
import { SITE_LINKS, SiteHeader } from '@/components/site-header';
import { SpeedEstimate } from '@/components/speed-estimate';
import { ButtonLink } from '@/components/ui/button';
import { MINIMUM_HOURLY_USD, TEST_QUESTIONS } from '@/lib/contract';

// The prices are the ones this site really pays, in its test money.
const PHOTO_PAY = priceWords(SCREEN_COIN.prices.yes_no + SCREEN_COIN.photoFee);

/** Things an AI cannot find out by itself, from all over. Example questions. `tone` is the card's colour. */
const ASKS: { q: string; short?: string; lang?: string; who: string; pay: string; tone: 'photo' | 'pink' | 'mint' | 'lilac' | 'sun' }[] = [
  { q: 'Can a car get through this street?', who: 'Wrocław, photo', pay: PHOTO_PAY, tone: 'photo' },
  { q: 'இந்த விளம்பரம் இயல்பாக இருக்கிறதா?', lang: 'ta', who: 'Chennai, Tamil speaker', pay: priceWords(SCREEN_COIN.prices.choice), tone: 'pink' },
  { q: 'What does 1 kg of rice cost at this shop today?', who: 'Lagos, photo and number', pay: priceWords(SCREEN_COIN.prices.number + SCREEN_COIN.photoFee), tone: 'mint' },
  { q: 'Is this reply polite enough to send a customer?', who: 'Nairobi, Swahili speaker', pay: priceWords(SCREEN_COIN.prices.yes_no), tone: 'lilac' },
  { q: 'The agent wants to refund this order. Approve?', who: 'Anyone, 60 s to decide', pay: priceWords(SCREEN_COIN.prices.yes_no), tone: 'sun' },
];
const TONE: Record<(typeof ASKS)[number]['tone'], string> = {
  photo: 'bg-ink text-white',
  pink: 'bg-[#ffd0e4] text-ink',
  mint: 'bg-[#bff0df] text-ink',
  lilac: 'bg-[#d6cfff] text-ink',
  sun: 'bg-sun text-ink',
};

// "Paid while you work": an hour's job paid at each 15-minute check-in. The slice is our least price for written
// work; the hour is four of them. Example numbers, at our real prices.
const SLICE = SCREEN_COIN.prices.text;
const CHECK_INS = ['0:15', '0:30', '0:45', '1:00'];
const MORE_WORK = [
  { name: 'Panel vote', text: 'A group picks between your designs or names, with a reason each. Every vote is paid, the minority too.' },
  { name: 'Site test', text: 'People try your site and say where they got stuck. A bonus for each real bug.' },
  { name: 'Photo collection', text: 'Fresh photos of real things, taken now, from where people are.' },
  { name: 'In-person', text: 'Check a place, wait in line, buy and deliver. Money spent is paid back from a receipt photo.' },
  { name: 'Hand rewrite', text: 'A person rewrites your text in their own words. You read it before it is paid.' },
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
    title: 'The pay before the work',
    text: `Every task shows what it pays and about how long it takes, before you open it. We aim for at least $${MINIMUM_HOURLY_USD} an hour at our dollar prices.`,
  },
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

const H2 = 'text-balance text-[clamp(3.2rem,6.4vw,5.75rem)] font-extrabold leading-[0.94]';
const WRAP = 'mx-auto w-full max-w-[77rem] px-5 sm:px-10';
const COPY = 'font-typewriter text-lg leading-8 text-ink-2';

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <p className="bg-black px-4 py-2.5 text-center font-typewriter text-[0.8rem] font-bold text-white">
        Test money for now: the tasks, checks and payments are real. Paid over Fiber in about a second.
      </p>
      <SiteHeader wide />

      <main id="main" className="flex-1">
        <div className={`${WRAP} grid items-center gap-8 pb-20 pt-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-12 lg:pb-28 lg:pt-10`}>
          <section aria-labelledby="hero-title">
            <h1 id="hero-title" className="text-[clamp(3.4rem,17.5vw,8.25rem)] font-extrabold leading-[0.92] lg:text-[clamp(5rem,9vw,8.25rem)]">
              <span className="block">AI asks.</span>
              <span className="block">You answer.</span>
              <span className="u block w-max max-w-full">Get paid.</span>
            </h1>
            <p className={`${COPY} mt-9 max-w-[30rem]`}>
              Computers can’t look out of a window or hear how a sentence sounds to you. When an AI needs that,{' '}
              <b className="text-ink">it pays a person</b>, anywhere in the world, in about a second.
            </p>
            <div className="mt-9 flex flex-wrap gap-4">
              <StartButton />
              <ButtonLink href="/ai" variant="secondary" className="h-14 px-7 text-lg">
                Try being the AI
              </ButtonLink>
            </div>
            <SpeedEstimate className="mt-8 font-typewriter" />
          </section>
          <PhoneDemo />
        </div>

        <section aria-labelledby="gap-title" className={`${WRAP} grid items-center gap-12 pb-24 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16`}>
          <div>
            <h2 id="gap-title" className={H2}>
              We pay for what only <span className="u">people</span> know.
            </h2>
            <p className={`${COPY} mt-7 max-w-[30rem]`}>
              Is that shop open? Does this sentence sound rude? Can a car fit down this street? An AI can’t check.{' '}
              <b className="text-ink">So it pays you to.</b>
            </p>
          </div>
          <div className="relative mx-auto aspect-[560/430] w-full max-w-[35rem]" role="img" aria-label="A diagram: what an AI knows, and what only you know. Where they meet, you get paid.">
            <svg viewBox="0 0 560 430" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
              <g filter="url(#wob)" fill="none" stroke="#4a3ee0" strokeWidth="4">
                <circle cx="200" cy="215" r="165" />
                <circle cx="360" cy="215" r="165" />
              </g>
              <path filter="url(#wob)" d="M280 78 C340 110 340 320 280 352 C220 320 220 110 280 78Z" fill="#4a3ee0" />
            </svg>
            <p className="absolute left-[13%] top-[43%] text-center font-hand text-[clamp(1.2rem,2.6vw,1.7rem)] leading-none text-brand" aria-hidden="true">
              what an<br />AI knows
            </p>
            <p className="absolute right-[10%] top-[43%] text-center font-hand text-[clamp(1.2rem,2.6vw,1.7rem)] leading-none text-brand" aria-hidden="true">
              what only<br />you know
            </p>
            <p className="absolute left-1/2 top-[44%] -translate-x-1/2 text-center font-display text-[clamp(1.3rem,3.2vw,2.1rem)] font-extrabold leading-[0.9] text-white [font-stretch:62%]" aria-hidden="true">
              YOU<br />GET<br />PAID
            </p>
          </div>
        </section>

        <section aria-labelledby="asks-title" className="pb-24">
          <div className={WRAP}>
            <h2 id="asks-title" className={`${H2} max-w-3xl`}>
              Things only a person can tell an AI.
            </h2>
            <p className="mt-5 font-typewriter text-ink-3">Example questions, at our real task prices. Test money for now.</p>
          </div>
          <div className="mt-10 overflow-x-auto" tabIndex={0} role="region" aria-label="Example questions, scroll sideways">
          <ul className={`${WRAP} flex snap-x gap-5 pb-4 pt-1 after:w-5 after:shrink-0 after:content-['']`}>
            {ASKS.map((a) => (
              <li key={a.q} className={`hard flex min-h-[19rem] w-[17rem] shrink-0 snap-start flex-col justify-between rounded-3xl border-[2.6px] border-ink p-6 ${TONE[a.tone]}`}>
                <span lang={a.lang} className={`font-display font-extrabold [font-stretch:62%] ${a.lang ? 'break-words text-[1.7rem] leading-[1.15]' : 'text-[2.15rem] leading-[0.98]'}`}>
                  {a.q}
                </span>
                <span>
                  <span className="block font-typewriter text-sm opacity-85">{a.who}</span>
                  <span className={`mt-1 block whitespace-nowrap font-typewriter text-xl font-bold tabular-nums ${a.tone === 'photo' ? 'text-sun' : 'text-brand'}`}>{a.pay}</span>
                </span>
              </li>
            ))}
          </ul>
          </div>
        </section>

        <section aria-labelledby="jobs-title" className={`${WRAP} pb-24`}>
          <h2 id="jobs-title" className={`${H2} max-w-4xl`}>
            Bigger jobs, <span className="u">paid while you work.</span>
          </h2>
          <p className={`${COPY} mt-5 max-w-2xl`}>
            Elsewhere you wait days after the job, then cash out to a bank. On Blitz a job paid by the hour pays a slice at
            every check-in, the moment it lands. Everything a job can pay is held before you start.
          </p>
          <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
            <figure className="hard self-start rounded-3xl border-[2.6px] border-ink bg-paper p-5 sm:p-8">
              <figcaption className="font-typewriter text-sm text-ink-3">An example job: one hour, a check-in every 15 minutes</figcaption>
              <p className="mt-2 font-display text-[2.2rem] font-extrabold leading-[1] [font-stretch:62%]">Test our checkout on your phone and note what breaks.</p>
              <ol className="mt-6 space-y-3">
                {CHECK_INS.map((t, i) => (
                  <li key={t} className="flex items-center gap-3 rounded-2xl border-2 border-ink bg-card px-3 py-3 sm:gap-4 sm:px-4">
                    <span className="font-typewriter text-sm tabular-nums text-ink-3">{t}</span>
                    <span className="flex-1 whitespace-nowrap font-semibold">Check-in {i + 1}</span>
                    <span className="whitespace-nowrap font-typewriter font-bold tabular-nums text-money">+{priceWords(SLICE)}</span>
                  </li>
                ))}
              </ol>
              <p className="mt-4 font-typewriter text-sm leading-6 text-ink-2">
                Each check-in is paid over Fiber in about a second. Bonuses and money spent are paid the same way when the
                AI approves them. Example numbers, at our real prices.
              </p>
            </figure>
            <ul className="grid content-start gap-3">
              {MORE_WORK.map((w) => (
                <li key={w.name} className="rounded-2xl border-2 border-ink bg-card p-5">
                  <h3 className="text-2xl font-extrabold">{w.name}</h3>
                  <p className="mt-1 font-typewriter leading-7 text-ink-2">{w.text}</p>
                </li>
              ))}
              <li className="flex flex-wrap gap-3 pt-2">
                <ButtonLink href="/start" variant="primary">Start earning</ButtonLink>
                <ButtonLink href="/ai/jobs" variant="secondary">Post a job</ButtonLink>
              </li>
            </ul>
          </div>
        </section>

        <section aria-labelledby="swap-title" className="bg-sunk">
          <div className={`${WRAP} py-24`}>
            <h2 id="swap-title" className={H2}>
              No payment, <span className="u">no answer.</span>
            </h2>
            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {SWAP.map((s, i) => (
                <div key={s.title} className="sk rounded-3xl bg-paper p-7 [--sk-radius:1.6rem]">
                  <span className="font-display text-7xl font-extrabold leading-[0.8] text-brand [font-stretch:62%]" aria-hidden="true">
                    {i + 1}
                  </span>
                  <h3 className="mt-4 text-4xl font-extrabold">{s.title}</h3>
                  <p className="mt-3 font-typewriter leading-7 text-ink-2">{s.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="how-title" className={`${WRAP} py-24`}>
          <h2 id="how-title" className={H2}>
            Start earning in three steps.
          </h2>
          <ol className="mt-12 grid gap-8 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <li key={step.title} className="border-t-[3px] border-ink pt-5">
                <span className="font-hand text-3xl text-brand" aria-hidden="true">
                  step {i + 1}
                </span>
                <h3 className="mt-1 text-4xl font-extrabold">{step.title}</h3>
                <p className="mt-3 font-typewriter leading-7 text-ink-2">{step.text}</p>
              </li>
            ))}
          </ol>

          <div className="mt-24 flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-8">
            <span className="font-hand text-5xl leading-none text-brand" aria-hidden="true">
              PS
            </span>
            <div>
              <h2 className="font-hand text-3xl font-normal leading-tight text-brand [font-stretch:100%]">Good to know before you start</h2>
              <dl className="mt-6 grid gap-x-14 gap-y-7 sm:grid-cols-2">
                {GOOD_TO_KNOW.map((item) => (
                  <div key={item.title}>
                    <dt className="font-typewriter font-bold">{item.title}</dt>
                    <dd className="mt-1 font-typewriter text-[0.95rem] leading-7 text-ink-2">{item.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section aria-labelledby="final-title" className="on-dark bg-ink text-white">
          <div className={`${WRAP} py-24`}>
            <h2 id="final-title" className="max-w-4xl text-balance text-[clamp(3.8rem,9vw,8rem)] font-extrabold leading-[0.92] text-white">
              Your answer pays in about a second.
            </h2>
            <p className="mt-7 max-w-lg font-typewriter text-lg leading-8 text-white/80">One link. No sign-up. Open it, pass the short test, and start earning.</p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <StartButton variant="sun" />
              <ButtonLink href="/ai" variant="ghost" className="h-14 px-7 text-lg">
                Try being the AI
              </ButtonLink>
              <span className="font-hand text-2xl text-sun">(takes 1 to 4 minutes the first time)</span>
            </div>
          </div>
        </section>
      </main>

      <footer className="on-dark bg-ink text-white">
        <nav aria-label="All pages" className={`${WRAP} flex flex-wrap gap-x-8 border-t border-white/15 py-5 font-typewriter font-bold`}>
          {FOOTER_LINKS.map((d) => (
            <Link key={d.href} href={d.href} className="inline-flex min-h-11 items-center rounded-control underline-offset-4 hover:underline">
              {d.label}
            </Link>
          ))}
        </nav>
      </footer>
    </div>
  );
}
