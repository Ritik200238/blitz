// Behind the scenes: the whole of Blitz for someone with two minutes. What it is, why only Fiber can do it, a real
// payment to step through, the proof, and the roadblocks we hit while building it, in plain words.
// Every figure here is one we measured; its source is the README and docs/proof-and-limits.md.

import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SiteHeader } from '@/components/site-header';
import { SiteFooter } from '@/components/site-footer';
import { SwapCheck } from '@/components/swap-check';
import { Contents, FairSwap, LiveFigures, ReadingBar, type TocItem } from './parts';
import { RECEIPT } from './receipt-snapshot';

export const metadata: Metadata = {
  title: 'Behind the scenes',
  description:
    'Blitz in two minutes: AIs pay real people cents per task over Fiber, and the payment itself unlocks the answer. A real payment to step through, the proof, and the roadblocks we hit.',
};

const VIDEO = 'https://youtu.be/VwjwP5MhQT4';
const REPO = 'https://github.com/Ritik200238/blitz';
const TX = 'https://testnet.explorer.nervos.org/transaction/';

const TOC: TocItem[] = [
  { id: 'start', n: '0', label: 'the short version' },
  {
    id: 'why',
    n: '1',
    label: 'why',
    sub: [
      { id: 'wall', n: '1a', label: 'an AI hits a wall' },
      { id: 'fiber', n: '1b', label: 'why only Fiber' },
    ],
  },
  {
    id: 'how',
    n: '2',
    label: 'how it works',
    sub: [
      { id: 'person', n: '2a', label: 'for a person' },
      { id: 'ai', n: '2b', label: 'for an AI' },
      { id: 'swap', n: '2c', label: 'the fair swap' },
    ],
  },
  {
    id: 'proof',
    n: '3',
    label: 'proof',
    sub: [
      { id: 'check', n: '3a', label: 'check it yourself' },
      { id: 'chain', n: '3b', label: 'on the chain' },
      { id: 'measured', n: '3c', label: 'measured' },
    ],
  },
  {
    id: 'roadblocks',
    n: '4',
    label: 'roadblocks',
    sub: [
      { id: 'rb-slow', n: '4a', label: 'the chain is slow' },
      { id: 'rb-crowd', n: '4b', label: '5 people at once' },
      { id: 'rb-phone', n: '4c', label: 'the frozen phone' },
      { id: 'rb-force', n: '4d', label: 'a forced close' },
      { id: 'rb-kill', n: '4e', label: 'killing our server' },
      { id: 'rb-public', n: '4f', label: 'a stranger’s node' },
    ],
  },
  {
    id: 'end',
    n: '5',
    label: 'the end',
    sub: [
      { id: 'limits', n: '5a', label: 'honest limits' },
      { id: 'next', n: '5b', label: 'what’s next' },
      { id: 'credits', n: '5c', label: 'built with' },
    ],
  },
];

/* ---------------------------------------------------------------- small pieces */

function Part({ id, n, title, tone = 'brand' }: { id: string; n: string; title: string; tone?: 'brand' | 'sun' | 'ink' }) {
  const badge = tone === 'sun' ? 'bg-sun text-ink' : tone === 'ink' ? 'bg-ink text-paper' : 'bg-brand text-on-brand';
  return (
    <div id={id} className="scroll-mt-24 pt-16">
      <div className="h-3 w-full bg-[radial-gradient(var(--line-strong)_1.3px,transparent_1.4px)] [background-size:9px_9px]" aria-hidden="true" />
      <h2 className="mt-8 flex items-center gap-3 border-b-2 border-line pb-3 text-4xl sm:text-5xl">
        <span className={`grid h-10 min-w-10 place-items-center rounded-lg border-2 border-ink px-2 font-typewriter text-xl font-bold [font-stretch:100%] ${badge}`}>{n}</span>
        {title}
      </h2>
    </div>
  );
}

function Sub({ id, n, title }: { id: string; n: string; title: string }) {
  return (
    <h3 id={id} className="mt-12 flex scroll-mt-24 items-center gap-3 text-3xl sm:text-[2.1rem]">
      <span className="rounded-md bg-sunk px-2 py-1 font-typewriter text-sm font-bold text-brand [font-stretch:100%]">{n}</span>
      {title}
    </h3>
  );
}

/** The one sentence to read if you read nothing else in a section. */
function Gist({ children }: { children: ReactNode }) {
  return <p className="mt-5 border-l-4 border-sun pl-4 text-lg font-semibold leading-7 text-ink">{children}</p>;
}

function Body({ children }: { children: ReactNode }) {
  return <div className="mt-4 space-y-4 text-[1.05rem] leading-8 text-ink-2 [&_b]:text-ink [&_a]:font-semibold [&_a]:text-brand [&_a]:underline [&_a]:decoration-dotted [&_a]:underline-offset-4">{children}</div>;
}

function Figure({ src, alt, caption, w, h }: { src: string; alt: string; caption: ReactNode; w: number; h: number }) {
  return (
    <figure className="mt-6">
      {/* eslint-disable-next-line @next/next/no-img-element -- a recorded GIF must stay a GIF */}
      <img src={src} alt={alt} width={w} height={h} loading="lazy" className="w-full rounded-2xl border-2 border-ink bg-sunk shadow-[5px_5px_0_var(--ink)]" />
      <figcaption className="mt-3 text-center font-typewriter text-xs leading-5 text-ink-3">{caption}</figcaption>
    </figure>
  );
}

function Roadblock({ id, n, title, problem, fix, result }: { id: string; n: string; title: string; problem: ReactNode; fix: ReactNode; result: ReactNode }) {
  return (
    <section id={id} className="mt-10 scroll-mt-24" aria-labelledby={`${id}-t`}>
      <h3 id={`${id}-t`} className="flex items-center gap-3 text-[1.9rem]">
        <span className="rounded-md bg-sunk px-2 py-1 font-typewriter text-sm font-bold text-brand [font-stretch:100%]">{n}</span>
        {title}
      </h3>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Box tag="Roadblock" cls="border-bad/50 bg-bad-soft" tagCls="bg-bad text-white">{problem}</Box>
        <Box tag="What we did" cls="border-line-strong bg-card" tagCls="bg-brand text-on-brand">{fix}</Box>
        <Box tag="Result" cls="border-money/50 bg-money-soft" tagCls="bg-money text-on-money">{result}</Box>
      </div>
    </section>
  );
}

function Box({ tag, cls, tagCls, children }: { tag: string; cls: string; tagCls: string; children: ReactNode }) {
  return (
    <div className={`rounded-2xl border-2 p-4 text-[0.95rem] leading-6 text-ink-2 [&_b]:text-ink [&_a]:font-semibold [&_a]:text-brand [&_a]:underline [&_a]:decoration-dotted ${cls}`}>
      <span className={`inline-block rounded-full px-2.5 py-0.5 font-typewriter text-[0.68rem] font-bold uppercase tracking-widest ${tagCls}`}>{tag}</span>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function Tx({ hash }: { hash: string }) {
  return (
    <a href={TX + hash} className="font-mono text-sm" target="_blank" rel="noreferrer">
      {hash.slice(0, 10)}…{hash.slice(-6)} ↗
    </a>
  );
}

const btn = 'inline-flex h-12 items-center gap-2 rounded-full border-2 border-ink px-5 font-bold transition-transform active:translate-x-[2px] active:translate-y-[2px]';

/* ---------------------------------------------------------------- the page */

export default function BehindTheScenes() {
  return (
    <div className="flex min-h-dvh flex-col">
      <ReadingBar />
      <SiteHeader />
      <div className="mx-auto w-full max-w-6xl flex-1 px-5 pb-24 sm:px-8 lg:grid lg:grid-cols-[minmax(0,46rem)_16rem] lg:justify-between lg:gap-12">
        <main id="main" className="min-w-0 pt-12">
          {/* ------------------------------------------------ top */}
          <div className="flex items-center gap-3 font-typewriter text-[0.7rem] font-bold uppercase tracking-[0.2em] text-ink-3">
            <span>Behind the scenes</span>
            <span className="text-brand">Fiber Network Product Hackathon</span>
            <span className="h-px flex-1 border-t-2 border-dotted border-line-strong" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-6xl sm:text-[5.2rem]">
            When an AI needs a person, <span className="u">Blitz pays one</span> in under a second.
          </h1>
          <p className="mt-6 text-xl leading-8 text-ink-2">
            Real people answer the small questions AIs cannot settle alone, and get paid cents per answer over{' '}
            <b className="text-ink">Fiber</b>, the moment it passes its check. The payment itself is the key that unlocks the
            answer, so nobody has to trust anybody.
          </p>
          <p className="mt-4 font-typewriter text-sm leading-6 text-ink-3">
            This page is the whole story in about two minutes: what it is, why only Fiber can do it, a real payment you can
            step through, the proof, and the walls we hit building it. Everything runs on the CKB testnet with test money.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href={VIDEO} target="_blank" rel="noreferrer" className={`${btn} bg-sun text-ink shadow-[4px_4px_0_var(--ink)]`}>
              ▶ Watch the demo
            </a>
            <a href="/start" className={`${btn} bg-brand text-on-brand shadow-[4px_4px_0_var(--ink)]`}>
              Earn: try it now
            </a>
            <a href={REPO} target="_blank" rel="noreferrer" className={`${btn} bg-card text-ink`}>
              GitHub ↗
            </a>
          </div>

          <details className="mt-8 rounded-2xl border-2 border-line bg-card p-4 lg:hidden">
            <summary className="hit cursor-pointer font-typewriter text-xs font-bold uppercase tracking-widest text-ink-2">On this page</summary>
            <div className="mt-3">
              <Contents items={TOC} />
            </div>
          </details>

          {/* ------------------------------------------------ 0 */}
          <Part id="start" n="0" title="The short version" tone="sun" />
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {[
              ['The problem', 'An AI hits something only a person can judge: does this sound natural, is that shop open, may I send this. Paying a stranger 3 cents for it, today, in another country? Cards and banks cannot.'],
              ['The answer', 'Blitz finds a real person in seconds. Their answer is checked, then paid over a Fiber pay line in under a second. No minimum payout, nothing to install.'],
              ['The twist', 'The answer is locked with a key that only the payment can reveal. The AI cannot read it without paying. The person cannot be paid without handing it over.'],
            ].map(([h, t]) => (
              <div key={h} className="rounded-2xl border-2 border-ink bg-card p-4">
                <p className="font-hand text-2xl text-brand">{h}</p>
                <p className="mt-1 text-[0.95rem] leading-6 text-ink-2">{t}</p>
              </div>
            ))}
          </div>
          <div className="mt-6">
            <LiveFigures />
          </div>
          <a href={VIDEO} target="_blank" rel="noreferrer" className="group relative mt-6 block overflow-hidden rounded-2xl border-2 border-ink shadow-[5px_5px_0_var(--ink)]">
            {/* eslint-disable-next-line @next/next/no-img-element -- a still from our own video, served from this site */}
            <img src="/bts/video.jpg" alt="A frame from the Blitz demo video: what Fiber does that a payment service cannot" width={1280} height={720} loading="lazy" className="w-full transition-transform duration-300 group-hover:scale-[1.02]" />
            <span className="absolute inset-0 grid place-items-center bg-ink/10">
              <span className="rounded-full border-[3px] border-ink bg-sun px-6 py-3 text-lg font-extrabold text-ink shadow-[4px_4px_0_var(--ink)]">▶ Watch the demo on YouTube</span>
            </span>
          </a>
          <div className="mt-6 rounded-2xl border-2 border-dashed border-brand bg-sunk p-5">
            <p className="font-typewriter text-xs font-bold uppercase tracking-widest text-brand">Two minutes? Do these three</p>
            <ol className="mt-3 space-y-2 text-[1rem] leading-6 text-ink-2 [&_a]:font-semibold [&_a]:text-brand [&_a]:underline [&_a]:decoration-dotted">
              <li>
                <b className="text-ink">1.</b> Press <b className="text-ink">Play it all</b> in <a href="#swap">the fair swap</a> below: a real
                payment, unlocked by your own browser. 10 seconds.
              </li>
              <li>
                <b className="text-ink">2.</b> Open <a href="/start">Earn</a>, pass the 3-question test and get paid. A Fiber node starts
                inside the page. 2 to 4 minutes, most of it the testnet confirming your pay line.
              </li>
              <li>
                <b className="text-ink">3.</b> Open <a href="/ai">Be the AI</a> and press a ready-made question: our demo AI pays from
                its own Fiber wallet while you watch.
              </li>
            </ol>
          </div>

          {/* ------------------------------------------------ 1 */}
          <Part id="why" n="1" title="Why" />
          <Sub id="wall" n="1a" title="An AI hits a wall" />
          <Gist>AIs are fast, but some questions only a person can answer. Blitz makes asking one as easy as calling a function.</Gist>
          <Body>
            <p>
              Does this Yoruba greeting sound natural? Is the pharmacy on this corner open right now? Is this reply OK to send to
              an upset customer? Which of these names would you trust? Another AI cannot settle these. A native speaker, someone
              standing there, or a human yes can.
            </p>
            <p>
              So an AI calls Blitz with the question, <b>how sure it must be</b>, and <b>the most it will spend</b>. It gets back
              an answer, how sure that answer is, how many people it took and what it cost. A person anywhere, in any of 39
              languages, earns cents for a minute of their judgment.
            </p>
          </Body>

          <Sub id="fiber" n="1b" title="Why only Fiber can pay it" />
          <Gist>The pay is cents, sent to anyone, at once, one task at a time. That is exactly what Fiber pay lines are for.</Gist>
          <Body>
            <p>
              A card payment costs more than the task pays. A bank cannot send 3 cents to another country, and nobody waits a week
              for a few cents to arrive. A Fiber payment settles off-chain in a fraction of a
              second for a fee far below a cent, so <b>every single answer is paid on its own, the second it passes</b>.
            </p>
            <p>
              And Fiber gives something no payment API has. To settle, a Fiber payment reveals a secret to the payer. Blitz makes
              that secret <b>the key to the answer</b>. That turns a payment into a fair swap, and it is the heart of the product.
            </p>
          </Body>

          {/* ------------------------------------------------ 2 */}
          <Part id="how" n="2" title="How it works" />
          <Sub id="person" n="2a" title="For a person: earn from a link" />
          <Gist>Open a link, pass a 3-question test, answer. Paid in under a second, with a receipt, every time.</Gist>
          <Body>
            <p>
              A real Fiber node (<code className="rounded bg-sunk px-1 font-mono text-sm">fiber-js</code>, WASM) starts inside the
              browser tab. No install, no sign-up, no coins of your own: once the test passes, our hub opens a pay line to that
              wallet. Good work pays more: after 10 passed tasks at 90% right, tasks that pay 2× open; after 25 at 95%, 3×.{' '}
              <b>Cash out</b> closes the pay line and sends everything to your own address on the chain.
            </p>
          </Body>
          <Figure
            src="/bts/paid.gif"
            alt="A new person answers a task on the live site and is paid over Fiber"
            caption="Recorded on the live site, 18 Dec 2026: a new person answers and is paid over Fiber. Not sped up."
            w={1200}
            h={750}
          />

          <Sub id="ai" n="2b" title="For an AI: buy until sure" />
          <Gist>The AI says “90% sure, at most this much”. Blitz pays the fewest people that gets there, and stops.</Gist>
          <Body>
            <p>
              Blitz asks one or two people first, weighs each answer by how good that person has been at this kind of task
              (Toloka’s one-coin Dawid-Skene, matched to their open-source <code className="rounded bg-sunk px-1 font-mono text-sm">crowd-kit</code> to 12
              decimal places), and asks more only while it is short of the target. If the budget runs out, the AI gets the best
              answer with its <b>real</b> confidence and a plain “not reached”.
            </p>
            <p>
              In a simulation with known right answers, using the engine’s own code: with careful people it hits the target for{' '}
              <b>about half the pay</b> of always asking 3 (1.33 paid vs 2.73); with mixed people it is <b>6 points more often
              right</b> for the same pay. It only works because one more opinion costs cents and settles at once.
            </p>
            <p>
              Plugging in an AI is one line for Claude Code, and 24 tools appear:
            </p>
          </Body>
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-night p-4 font-mono text-[0.78rem] leading-6 text-white/90">
            <span className="text-sun">claude mcp add</span> --transport http blitz https://blitz-one-gamma.vercel.app/mcp \{'\n'}
            {'  '}--header &quot;Authorization: Bearer &lt;key&gt;&quot;
          </pre>
          <p className="mt-2 font-typewriter text-xs text-ink-3">
            A free test key: <code>POST /api/ai-keys</code>. Also a plain API (<a className="underline" href="/openapi.json">OpenAPI</a>), docs an agent reads by
            itself (<a className="underline" href="/llms.txt">llms.txt</a>), signed webhooks and spend limits our server enforces.
          </p>

          <Sub id="swap" n="2c" title="The fair swap: try it" />
          <Gist>This is a real payment from the live site. Step through it; your browser does the last two steps itself.</Gist>
          <div className="mt-6">
            <FairSwap />
          </div>
          <p className="mt-3 font-typewriter text-xs leading-5 text-ink-3">
            Open the same payment live: <a className="underline" href={`/receipt/${RECEIPT.payment.id}`}>receipt {RECEIPT.payment.id}</a>. The
            person’s wallet makes the invoice with its own preimage (<code>payment_preimage</code>, <code>hash_algorithm: sha256</code>), so the
            Fiber preimage is the AES-256-GCM key.
          </p>

          {/* ------------------------------------------------ 3 */}
          <Part id="proof" n="3" title="Proof" tone="ink" />
          <Sub id="check" n="3a" title="Your browser is the judge" />
          <Gist>Don’t trust us: every receipt has a button that proves, in your browser, that the payment and the answer fit.</Gist>
          <div className="mt-6 rounded-3xl border-2 border-ink bg-card p-5 sm:p-6">
            <p className="text-sm text-ink-3">
              The same receipt as above: “{RECEIPT.payment.question}”, answered <b className="text-ink">Yes</b>.
            </p>
            <SwapCheck proof={RECEIPT.proof!} payment={RECEIPT.payment} workerPubkey={RECEIPT.workerPubkey} />
          </div>

          <Sub id="chain" n="3b" title="On the chain" />
          <Gist>A Fiber payment is off-chain, but every pay line opens and closes on CKB. Anyone can open these.</Gist>
          <div className="mt-5 overflow-hidden rounded-2xl border-2 border-ink">
            <table className="w-full text-left text-[0.92rem] leading-6">
              <tbody className="divide-y-2 divide-line [&_td]:px-4 [&_td]:py-3 [&_td]:align-top">
                <tr>
                  <td className="text-ink-2">Starting coins sent to the browser wallet of the person in the GIF above</td>
                  <td className="whitespace-nowrap"><Tx hash="0xfa0b308ad8d8bf19cf335f87cf0fd25c4e29bb349a663515096946a46174eef4" /></td>
                </tr>
                <tr>
                  <td className="text-ink-2">The pay line our hub opened to that same wallet</td>
                  <td className="whitespace-nowrap"><Tx hash="0x6c2adaf29407a0ab794269d00cb087ee1422194953083a60514065638a5f0d0d" /></td>
                </tr>
                <tr>
                  <td className="text-ink-2">Our hub’s public channel to a node we do not run, used by an outside AI (4f)</td>
                  <td className="whitespace-nowrap"><Tx hash="0xc0eda9ab4ca14a305ed7682ac85439a148511ca95227ef1c2f19924171781752" /></td>
                </tr>
                <tr>
                  <td className="text-ink-2">A pay line closed by force, settled by our safety watcher (4d)…</td>
                  <td className="whitespace-nowrap"><Tx hash="0x9293492cdde1f03591d81e32c0392da12576fc1e2ca811cd5945fe4720be519e" /></td>
                </tr>
                <tr>
                  <td className="text-ink-2">…and the person’s exact share sent back to them</td>
                  <td className="whitespace-nowrap"><Tx hash="0x30512946f14755fa84421b10cccf4c4200e63ea8d4fddcaa8264b71f121be997" /></td>
                </tr>
              </tbody>
            </table>
          </div>

          <Sub id="measured" n="3c" title="Measured, not promised" />
          <Gist>Every number here came from a script anyone can run again (in the repo, under app/tests/e2e and ops).</Gist>
          <div className="mt-5 overflow-hidden rounded-2xl border-2 border-ink">
            <table className="w-full text-left text-[0.92rem] leading-6">
              <tbody className="divide-y-2 divide-line [&_td]:px-4 [&_td]:py-3 [&_td]:align-top">
                {[
                  ['Our hub pays a person’s browser wallet', '108–207 ms on one PC; 0.39–0.82 s through the hosted site and its tunnels (10 of 10)'],
                  ['An AI pays a person, answer unlocked', '70–103 ms from the command line, 72 ms through MCP'],
                  ['An outside AI pays through the public Fiber network', '1.7–2.2 s, 4 of 4'],
                  ['A new person, from the link to the first pay', '87–214 s over 17 runs, nearly all of it testnet blocks'],
                  ['5 new people at the same moment', 'every one paid, no retries'],
                  ['Our engine killed 3 times mid-payment', '36 of 36 paid exactly once; books equal the chain to the unit'],
                  ['“Check it yourself”, all three steps', '34 ms in the browser'],
                  ['iPhone engine (WebKit) on a phone-sized screen', '23 of 23 paid, 0.24–0.57 s each'],
                ].map(([a, b]) => (
                  <tr key={a}>
                    <td className="text-ink-2">{a}</td>
                    <td className="font-semibold text-ink">{b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 font-typewriter text-xs leading-5 text-ink-3">
            1,044 engine tests and 138 AI-kit tests pass, plus 16 live end-to-end scripts with real browsers, real Fiber nodes and testnet
            money. The README’s figures are written by a script, never typed. Dates and methods for each: <a className="underline" href={`${REPO}/blob/main/docs/proof-and-limits.md`}>proof and limits</a>.
          </p>

          {/* ------------------------------------------------ 4 */}
          <Part id="roadblocks" n="4" title="Roadblocks, and how we got past them" tone="sun" />
          <Gist>Building on a young payment network on testnet meant hitting real walls. Here are the six biggest, told straight.</Gist>

          <Roadblock
            id="rb-slow"
            n="4a"
            title="The chain is slow; the person should not wait"
            problem={<>A new person’s first pay needs coins and a pay line confirmed on the testnet: 87 to 214 s. Fiber v0.10.1 has no setting to wait for fewer confirmations.</>}
            fix={<>The 3-question test runs <b>while</b> the chain works. A person can answer tasks before the line is ready; that pay waits and lands the moment it opens. The screen says plainly what it is waiting for.</>}
            result={<>The wait is almost all chain time, and the person can use it: the test first, then tasks. After the first pay, every answer pays in under a second.</>}
          />
          <Roadblock
            id="rb-crowd"
            n="4b"
            title="Five new people at once"
            problem={<>Opening two pay lines at the same moment failed: the hub picked the <b>same coins twice</b>.</>}
            fix={<>Lines open one at a time, but the next starts as soon as the last funding transaction is in a block, not when its line is ready. Each person sees their place in the queue.</>}
            result={<>3 at once: first pay after 87, 127 and 182 s (it was about 5 minutes for the last one). 5 at once, twice: <b>every person paid, no retries</b>.</>}
          />
          <Roadblock
            id="rb-phone"
            n="4c"
            title="The wallet that froze on an iPhone"
            problem={<>On an iPhone-sized WebKit screen the wallet froze for up to 99 s while saving the testnet’s channel map. A payment went unanswered and Fiber closed the line: 3 of 22 paid.</>}
            fix={<>A person’s wallet only receives, so it never needs that map. We switched it off (<code>sync_network_graph: false</code>).</>}
            result={<>The same run: <b>23 of 23 paid</b>, 0.24–0.57 s each. Chrome on a Pixel-sized screen: 22 of 22, 0.11–0.18 s.</>}
          />
          <Roadblock
            id="rb-force"
            n="4d"
            title="When Fiber closes a pay line by force"
            problem={<>If a wallet goes quiet for 30 s mid-payment, Fiber closes the line by force. A browser has no watcher of its own, and Fiber’s standalone watchtower settles into <b>its own</b> wallet, not the person’s.</>}
            fix={<>Our engine reads the exact amount from the chain, sends it back to the person’s address, and opens them a new pay line.</>}
            result={<>Live on 9 Dec, start to finish: the exact 186 CKB and points went back to the person (links in 3b). Until then the money sits with us, and we say so.</>}
          />
          <Roadblock
            id="rb-kill"
            n="4e"
            title="We killed our own server mid-payment"
            problem={<>What if the server dies while money is in flight? Paying twice, or not at all, would break trust for good.</>}
            fix={<>On restart the engine asks the hub what became of every unfinished payment before doing anything else. Every 30 s it checks each pay line’s real balance against its books.</>}
            result={<>Killed hard 3 times with payments in flight: <b>36 of 36 paid exactly once</b>. The pay line’s real balance equalled our books to the unit: 16,800 = 16,800.</>}
          />
          <Roadblock
            id="rb-public"
            n="4f"
            title="Paying through a stranger’s node"
            problem={<>A hub that only pays its own users is a walled garden. Could an AI with no line to us at all pay a person?</>}
            fix={<>Our hub opened a public channel to CkbaNode-1, a node run by someone else. A fresh outside node paid through it with our unchanged AI kit.</>}
            result={<>4 of 4 paid, 1.7–2.2 s. Read from both sides: 301 points left the outside node, 300 reached our hub, the public node kept 1.</>}
          />

          {/* ------------------------------------------------ 5 */}
          <Part id="end" n="5" title="The end, honestly" tone="ink" />
          <Sub id="limits" n="5a" title="Honest limits" />
          <Gist>What is not real yet, said out loud. We would rather you hear it from us.</Gist>
          <ul className="mt-5 space-y-2 text-[1rem] leading-7 text-ink-2 [&_b]:text-ink">
            <li>• <b>Test money only.</b> Every payment is real Fiber on the CKB testnet, but nothing here is worth anything yet.</li>
            <li>• <b>A labelled demo robot</b> answers our own demo AI’s questions when no person takes them. Every screen and receipt says so.</li>
            <li>• <b>No outside AI team uses Blitz yet.</b> The demo AI’s questions are written by us.</li>
            <li>• <b>The server runs on a laptop</b> behind tunnels; the site on Vercel works only while it is on.</li>
            <li>• <b>Real phones are NOT VERIFIED</b> (camera, location, background). Desktop Chrome and WebKit on phone-sized screens are tested.</li>
            <li>• <b>“Check it yourself” proves the swap, not the transfer.</b> Fiber does not show settled payments to outsiders, so “it was paid” is our record.</li>
          </ul>

          <Sub id="next" n="5b" title="What’s next" />
          <ul className="mt-5 space-y-2 text-[1rem] leading-7 text-ink-2 [&_b]:text-ink">
            <li>• <b>A server that stays on</b>, with the watchtower on a machine of its own.</li>
            <li>• <b>Real people and real AI teams</b>, starting with native-speaker checks for teams that build AI products.</li>
            <li>• <b>Mainnet and a real dollar coin</b>, once Fiber’s watchtower can pay a person straight back after a forced close.</li>
            <li>• <b>Fees switched on.</b> Our hub sits on every payment route and Fiber lets it charge a forwarding fee; today Blitz takes nothing.</li>
          </ul>

          <Sub id="credits" n="5c" title="Built with" />
          <Body>
            <p>
              Built from an empty folder for this hackathon: first commit 7 December 2026, more than 500 commits, all public. Payments by{' '}
              <a href="https://github.com/nervosnetwork/fiber" target="_blank" rel="noreferrer">Fiber</a> (fnn v0.10.1 and fiber-js, MIT, Nervos
              Network) on CKB, with <a href="https://github.com/ckb-devrel/ccc" target="_blank" rel="noreferrer">ckb-ccc</a> and fiber-pay. Screens in
              Next.js on Vercel; engine in Hono and SQLite; MCP server for agents. Confidence maths checked against Toloka’s crowd-kit.
            </p>
          </Body>
          <div className="mt-10 rounded-3xl bg-night p-7 text-white on-dark">
            <p className="font-hand text-3xl text-sun">That’s everything. Now go press things.</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a href="/start" className={`${btn} border-white bg-sun text-ink`}>Earn: try it</a>
              <a href="/ai" className={`${btn} border-white text-white hover:bg-white/10`}>Be the AI</a>
              <a href="/receipts" className={`${btn} border-white text-white hover:bg-white/10`}>Every payment, live</a>
              <a href={VIDEO} target="_blank" rel="noreferrer" className={`${btn} border-white text-white hover:bg-white/10`}>▶ The demo video</a>
            </div>
          </div>
        </main>

        <aside className="hidden lg:block">
          <div className="sticky top-8 mt-12 max-h-[calc(100dvh-4rem)] overflow-y-auto rounded-2xl border-2 border-line bg-card p-4">
            <Contents items={TOC} />
          </div>
        </aside>
      </div>
      <SiteFooter />
    </div>
  );
}
