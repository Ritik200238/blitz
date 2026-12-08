// The first page: Blitz is the human layer for AI agents. The live "human call" shows it in 10 seconds.
// Honest from the first line: test money for now, and the receipt is a labelled replay.

import Link from 'next/link';
import { StartButton } from '@/components/landing-live';
import { SpeedEstimate } from '@/components/speed-estimate';
import { HumanCall, SceneArt, type Scene } from '@/components/human-call';
import { LogoMark } from '@/components/ui/icons';
import { TEST_QUESTIONS } from '@/lib/contract';

const NEEDS = [
  {
    tag: '01 · Eyes on the real world',
    title: 'Ground truth, right now',
    asks: [
      'Is the pharmacy on Rua Augusta open right now? Photo of the door.',
      'Shelf price of 1 kg rice at this store today?',
      'Is this street flooded? Photo.',
      'Is there really a shop at this address? Photo of the sign.',
    ],
    why: 'An AI has no live view of the world. It guesses, and states guesses as facts. A person nearby knows in a minute.',
  },
  {
    tag: '02 · Native speaker',
    title: 'Does it sound right to us?',
    asks: [
      'Does this Tamil ad sound natural, or machine-made?',
      'Is this Swahili reply polite enough for a customer?',
      'Would this slogan offend people in Indonesia?',
    ],
    why: 'Studies show AI judges are biased and inconsistent in low-resource languages, and must be checked against native speakers.',
  },
  {
    tag: '03 · And more',
    title: 'Sign-offs and human taste',
    asks: ['The agent is about to email an angry customer. Send as is?', 'Which of these 2 thumbnails would you click?'],
    why: 'Actions that cannot be undone need a human yes. Taste is a fact about people, not something another AI can judge.',
  },
];

const FIELD: { scene: Scene; cap: string; who: string }[] = [
  { scene: 'door', cap: 'Is the pharmacy on Rua Augusta open right now? Photo of the door.', who: 'eyes on the world · yes/no + photo' },
  { scene: 'shelf', cap: 'Shelf price of 1 kg rice at this store today?', who: 'eyes on the world · number + photo' },
  { scene: 'flood', cap: 'Is this street flooded? Photo.', who: 'eyes on the world · yes/no + photo' },
  { scene: 'voice', cap: 'Does this Tamil ad sound natural, or machine-made?', who: 'native speaker · pick one' },
];

const SWAP = [
  { n: '1', text: 'The answer is locked with the payment’s secret.' },
  { n: '2', text: 'The AI pays the person over Fiber Network.' },
  { n: '3', text: 'Paying reveals the secret, so the answer opens.' },
  { n: '0', text: 'Ways to be stiffed. Both happen, or neither.' },
];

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
        <span className="flex items-center gap-2.5 font-display text-2xl font-extrabold tracking-tight">
          <LogoMark className="size-12" spin />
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
        <div className="grid items-center gap-12 pb-16 pt-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:pt-12">
          <section aria-labelledby="hero-title">
            <p className="inline-block rotate-1 border-[1.5px] border-dashed border-ink px-2.5 py-1 font-mono text-xs">PRACTICE MONEY · CKB TESTNET</p>
            <h1 id="hero-title" className="mt-5 font-display text-5xl font-extrabold leading-[0.95] tracking-[-0.02em] sm:text-6xl lg:text-7xl">
              Some things only <span className="tape-mark">a person</span> can see.
            </h1>
            <p className="mt-6 max-w-xl leading-7 text-ink-2">
              Blitz is the human layer for AI agents. When an AI needs eyes on a street, a shop or a shelf, or a native ear for a
              language, <b className="text-ink">a real person does it in seconds</b> and is <b className="text-ink">paid within a second</b> of
              the check. The answer unlocks for the AI only when the money lands.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              <StartButton />
              <Link href="/ai" className="hard-shadow inline-flex h-13 items-center border-2 border-ink bg-card px-5 font-semibold hover:bg-sunk">
                Give your AI a human
              </Link>
            </div>
            <SpeedEstimate className="mt-6" />
          </section>
          <section aria-label="A request from an AI, step by step">
            <HumanCall />
          </section>
        </div>

        <section aria-labelledby="needs-title" className="py-14">
          <h2 id="needs-title" className="font-display text-4xl font-extrabold leading-none sm:text-5xl">
            Field reports an AI can’t write.
          </h2>
          <p className="mt-3 max-w-2xl leading-7 text-ink-2">
            Every task here needs a body in a place or a voice from a culture. If another AI could answer it, it does not belong on Blitz.
          </p>
          <div className="mt-10 grid gap-7 sm:grid-cols-2 lg:grid-cols-4">
            {FIELD.map((f, i) => (
              <figure key={f.scene} className={`polaroid bg-white p-3 pb-4 shadow-[0_10px_26px_rgb(0_0_0/0.14)] ${i % 2 ? 'rotate-[1.6deg]' : '-rotate-2'}`}>
                <div className="h-40 overflow-hidden sepia-[.25]">
                  <SceneArt scene={f.scene} />
                </div>
                <figcaption>
                  <span className="mt-2.5 block font-display text-[1.05rem] leading-snug">“{f.cap}”</span>
                  <span className="mt-1.5 block font-mono text-[0.6875rem] text-ink-3">{f.who}</span>
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="mt-12 grid gap-5 lg:grid-cols-3">
            {NEEDS.map((need) => (
              <article key={need.tag} className="hard-shadow border-2 border-ink bg-card p-5">
                <p className="font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-ink-3">{need.tag}</p>
                <h3 className="mt-2 font-display text-2xl font-extrabold">{need.title}</h3>
                <ul className="mt-3 space-y-1.5 text-sm">
                  {need.asks.map((ask) => (
                    <li key={ask} className="leading-6">
                      <span className="text-stamp" aria-hidden="true">— </span>
                      {ask}
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-sm leading-6 text-ink-3">{need.why}</p>
              </article>
            ))}
          </div>
        </section>

        <section aria-labelledby="swap-title" className="border-t border-line py-14">
          <h2 id="swap-title" className="font-display text-4xl font-extrabold leading-none sm:text-5xl">
            Fair by construction.
          </h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {SWAP.map((s) => (
              <div key={s.n + s.text} className="border-2 border-ink bg-card p-5">
                <p className={`font-display text-5xl font-extrabold ${s.n === '0' ? 'text-money' : 'text-stamp'}`}>{s.n}</p>
                <p className="mt-2 leading-6 text-ink-2">{s.text}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="how-title" className="border-t border-line py-14">
          <h2 id="how-title" className="font-display text-4xl font-extrabold leading-none sm:text-5xl">
            Start earning in 3 steps
          </h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-3">
            {STEPS.map((step, i) => (
              <li key={step.title} className="flex gap-3">
                <span
                  className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border-2 border-stamp font-mono text-xs font-semibold text-stamp"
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
        </section>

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
