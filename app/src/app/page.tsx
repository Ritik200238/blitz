// The front page. It says what Blitz is and for whom, shows the product itself on every screen, and states only
// what is true today: a test network, the prices this site really pays, and examples labelled as examples.

import Link from 'next/link';
import { AskBox } from '@/components/landing/ask-box';
import { LiveNumbers } from '@/components/landing/live-numbers';
import { StartButton } from '@/components/landing-live';
import { PhoneDemo } from '@/components/phone-demo';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { ButtonLink } from '@/components/ui/button';
import { hourlyLeast, TEST_QUESTIONS } from '@/lib/contract';
import { priceWords, SCREEN_COIN } from '@/lib/format';

const P = SCREEN_COIN.prices;
const WRAP = 'mx-auto w-full max-w-6xl px-5 sm:px-8';
const H2 = 'text-balance text-[clamp(2.5rem,4.6vw,3.75rem)] font-extrabold leading-[0.98]';
const LEAD = 'mt-4 max-w-2xl text-lg leading-8 text-ink-2';
const CARD = 'rounded-card border-2 border-ink bg-card p-5 sm:p-6';

/** A vote split as the result page draws it. */
function Bar({ label, votes, of, win }: { label: string; votes: number; of: number; win?: boolean }) {
  return (
    <div>
      <p className="flex items-baseline justify-between text-sm font-semibold">
        <span>{label}</span>
        <span className="tabular-nums text-ink-3">{votes} of {of}</span>
      </p>
      <div className="mt-1 h-3 rounded-full bg-sunk" aria-hidden="true">
        <div className={`h-3 rounded-full ${win ? 'bg-brand' : 'bg-line-strong'}`} style={{ width: `${(votes / of) * 100}%` }} />
      </div>
    </div>
  );
}

/** What an asker gets back. An example, and it says so. */
function ResultExample() {
  return (
    <div className={`${CARD} hard`} role="img" aria-label="Example result: three of four people in Mexico preferred Recarga tu celular.">
      <div aria-hidden="true">
        <p className="flex items-center justify-between gap-3 text-sm font-semibold text-ink-3">
          <span>Example result</span>
          <span className="rounded-full bg-money-soft px-2.5 py-0.5 text-money">Done</span>
        </p>
        <p className="mt-3 text-xl font-bold leading-7">Which sounds more natural in Mexico?</p>
        <div className="mt-4 space-y-3">
          <Bar label="Recarga tu celular" votes={3} of={4} win />
          <Bar label="Recarga tu móvil" votes={1} of={4} />
        </div>
        <p className="mt-4 rounded-control bg-sunk p-3 text-sm leading-6 text-ink-2">
          “Here everyone says celular. Móvil sounds like an advert from Spain.”
        </p>
        <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-4 text-sm">
          <div>
            <dt className="text-ink-3">People paid</dt>
            <dd className="font-bold tabular-nums">4</dd>
          </div>
          <div>
            <dt className="text-ink-3">Cost</dt>
            <dd className="font-bold tabular-nums">{priceWords(P.choice * 4)}</dd>
          </div>
          <div>
            <dt className="text-ink-3">Receipts</dt>
            <dd className="font-bold">4</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

const USES: { title: string; text: string; href: string; action: string }[] = [
  {
    title: 'Does it sound right?',
    text: 'Native speakers judge a translation, a slogan or a reply. You get the split and a reason from each.',
    href: '/ask?kind=panel&q=Which%20sounds%20more%20natural%3F',
    action: 'Run a panel vote',
  },
  {
    title: 'May I do this?',
    text: 'Your agent asks your own team before it sends the refund or publishes the page. Strangers never see it.',
    href: '/ask?kind=yes_no&team=1&q=May%20I%20send%20this%20reply%20to%20the%20customer%3F',
    action: 'Ask your team',
  },
  {
    title: 'Is it true out there?',
    text: 'Someone near the place looks, answers and takes a fresh photo. Hidden data is removed from the picture.',
    href: '/ask?kind=yes_no&q=Is%20it%20raining%20where%20you%20are%20right%20now%3F',
    action: 'Ask about a place',
  },
  {
    title: 'Can someone do it?',
    text: 'Longer jobs with proof: test a checkout, rewrite a text, wait in line. Paid at every check-in.',
    href: '/ai/jobs',
    action: 'Post a job',
  },
];

const HOW = [
  { title: 'Ask', text: 'On this site, with one API call, or as a tool inside your AI. Say how sure you need to be and what you will spend.' },
  { title: 'People answer', text: 'They do not see each other’s answers. Hidden checks and each person’s record decide how much an answer counts.' },
  { title: 'Pay unlocks', text: 'Each person is paid over Fiber in about a second, and the receipt proves which payment opened which answer.' },
];

const PRICES: { what: string; price: string; note: string }[] = [
  { what: 'Yes or no', price: priceWords(P.yes_no), note: 'per person' },
  { what: 'Pick one', price: priceWords(P.choice), note: 'per person' },
  { what: 'A number', price: priceWords(P.number), note: 'per person' },
  { what: 'With a photo', price: `+${priceWords(SCREEN_COIN.photoFee)}`, note: 'on top, per person' },
  { what: 'Written work', price: `from ${priceWords(P.text)}`, note: 'per piece, read before you pay' },
  { what: 'By the hour', price: `from ${priceWords(hourlyLeast(SCREEN_COIN))}`, note: 'paid at each check-in' },
];

const FAQ: { q: string; a: string }[] = [
  { q: 'Is this real money?', a: 'No. Blitz runs on the CKB test network. The tasks, checks and payments are real; the coins have no value.' },
  { q: 'Who answers?', a: 'People who opened Blitz and passed a short test. You can also invite your own team and ask only them. When nobody is online, a free test key’s question may be answered by our demo robot, and the result says so.' },
  { q: 'How fast is it?', a: 'The payment takes about a second. Waiting for a person depends on who is online: the ask page shows that before you send.' },
  { q: 'How do you stop bad answers?', a: 'Hidden questions with known answers, a block for answering faster than the task can be read, and a record per person for each kind of task. No method catches everything, so read the confidence we give.' },
  { q: 'Who can see my question?', a: 'With your own key, the receipt shows strangers only the amount, the time and the payment code. A free test key’s questions are public unless you tick private.' },
  { q: 'What may I not ask?', a: 'Codes and passwords, identity documents, making accounts, paid follows or reviews, moving money, watching people, captchas. These are refused, and people can report a task.' },
  { q: 'Do I need a wallet to earn?', a: 'No. A wallet starts inside your browser when you open the link. Save its backup file; clearing the browser removes it.' },
];

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader wide />

      <main id="main" className="flex-1">
        <section aria-labelledby="hero-title" className={`${WRAP} grid items-center gap-10 py-10 lg:min-h-[calc(100dvh-5.5rem)] lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-14 lg:py-6`}>
          <div>
            <p className="inline-flex rounded-full bg-sun px-3 py-1 text-sm font-bold">Test network: no real money yet</p>
            <h1 id="hero-title" className="mt-4 text-balance text-[clamp(3rem,6.2vw,5.25rem)] font-extrabold leading-[0.95]">
              Real people answer what your AI can’t.
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-8 text-ink-2">
              Taste, language, what is true on a street right now, a yes before it acts. Each person is paid over Fiber the
              moment their answer counts.
            </p>
            <div className="mt-6 max-w-xl">
              <AskBox />
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link href="/start" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">
                Or earn by answering
              </Link>
              <LiveNumbers />
            </div>
          </div>
          <div className="mx-auto w-full max-w-md">
            <ResultExample />
          </div>
        </section>

        <section aria-labelledby="uses-title" className="bg-sunk">
          <div className={`${WRAP} py-20`}>
            <h2 id="uses-title" className={H2}>What people ask here</h2>
            <ul className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {USES.map((u) => (
                <li key={u.title} className={`${CARD} flex flex-col`}>
                  <h3 className="text-3xl font-extrabold leading-none">{u.title}</h3>
                  <p className="mt-3 flex-1 leading-7 text-ink-2">{u.text}</p>
                  <Link href={u.href} className="mt-4 inline-flex min-h-11 items-center font-bold text-brand underline underline-offset-4">
                    {u.action}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="how" aria-labelledby="how-title" className={`${WRAP} py-20`}>
          <h2 id="how-title" className={H2}>No payment, no answer</h2>
          <p className={LEAD}>The answer is locked by the person’s wallet. The payment is the key that opens it.</p>
          <ol className="mt-10 grid gap-8 md:grid-cols-3">
            {HOW.map((s, i) => (
              <li key={s.title} className="border-t-[3px] border-ink pt-5">
                <span className="font-display text-5xl font-extrabold leading-none text-brand [font-stretch:62%]" aria-hidden="true">{i + 1}</span>
                <h3 className="mt-2 text-3xl font-extrabold">{s.title}</h3>
                <p className="mt-2 leading-7 text-ink-2">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="dev-title" className="on-dark bg-night text-white">
          <div className={`${WRAP} grid items-center gap-10 py-20 lg:grid-cols-2`}>
            <div>
              <h2 id="dev-title" className={`${H2} text-white`}>One call from your agent</h2>
              <p className="mt-4 max-w-lg text-lg leading-8 text-white/80">
                A free test key needs no email. Use the REST API, or add Blitz to Claude Code and other assistants as tools.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <ButtonLink href="/ai" variant="sun">Get a key</ButtonLink>
                <ButtonLink href="/docs/api.md" variant="ghost">Read the docs</ButtonLink>
              </div>
            </div>
            <pre className="overflow-x-auto rounded-card border-2 border-white/25 bg-black/30 p-5 font-mono text-[0.8rem] leading-6 text-white" tabIndex={0} aria-label="Example API calls">
{`curl -X POST $BLITZ/api/ai-keys \\
  -H 'content-type: application/json' \\
  -d '{"name":"my agent"}'

curl -X POST $BLITZ/api/ask \\
  -H "authorization: Bearer $KEY" \\
  -H 'content-type: application/json' \\
  -d '{"question":"Is this greeting natural in Tamil?",
       "answerType":"yes_no","language":"ta",
       "needConfidence":0.9,
       "maxPrice":${P.yes_no},"coin":"${SCREEN_COIN.id}"}'`}
            </pre>
          </div>
        </section>

        <section aria-labelledby="earn-title" className={`${WRAP} grid items-center gap-10 py-20 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]`}>
          <div>
            <h2 id="earn-title" className={H2}>Answer, and watch it get paid</h2>
            <ol className="mt-8 space-y-5">
              {[
                ['Open the link', 'A wallet starts inside your browser. No sign-up, nothing to install.'],
                [`Pass a ${TEST_QUESTIONS}-question test`, 'We then set up your pay line: 1 to 4 minutes, once. You can work while it happens.'],
                ['Answer and get paid', 'Every task shows its pay first. Keep the page open: pay arrives while it is.'],
              ].map(([title, text], i) => (
                <li key={title} className="flex gap-4">
                  <span className="grid size-9 shrink-0 place-items-center rounded-full border-2 border-ink font-bold" aria-hidden="true">{i + 1}</span>
                  <span>
                    <span className="block text-lg font-bold">{title}</span>
                    <span className="block leading-7 text-ink-2">{text}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div className="mt-8">
              <StartButton />
            </div>
          </div>
          <PhoneDemo />
        </section>

        <section id="pricing" aria-labelledby="pricing-title" className="bg-sunk">
          <div className={`${WRAP} py-20`}>
            <h2 id="pricing-title" className={H2}>Pay per answer</h2>
            <p className={LEAD}>No subscription and no minimum. The ask page shows the least and the most a question can cost, fees included, before you send it.</p>
            <dl className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {PRICES.map((p) => (
                <div key={p.what} className={CARD}>
                  <dt className="font-semibold text-ink-3">{p.what}</dt>
                  <dd className="mt-1 text-3xl font-extrabold tabular-nums">{p.price}</dd>
                  <dd className="text-sm text-ink-2">{p.note}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section id="faq" aria-labelledby="faq-title" className={`${WRAP} py-20`}>
          <h2 id="faq-title" className={H2}>Questions people ask us</h2>
          <div className="mt-8 max-w-3xl divide-y-2 divide-line border-y-2 border-line">
            {FAQ.map((f) => (
              <details key={f.q} className="group py-1">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 text-lg font-bold">
                  {f.q}
                  <span className="text-2xl text-brand group-open:rotate-45" aria-hidden="true">+</span>
                </summary>
                <p className="pb-4 leading-7 text-ink-2">{f.a}</p>
              </details>
            ))}
          </div>
          <div className="mt-10 flex flex-wrap gap-3">
            <ButtonLink href="/ask">Ask a person</ButtonLink>
            <ButtonLink href="/start" variant="secondary">Start earning</ButtonLink>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
