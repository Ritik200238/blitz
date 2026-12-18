'use client';
// The moving parts of the behind-the-scenes page: the reading bar, the contents list that follows the reader,
// the live figures, and the fair swap a visitor steps through with a real receipt.

import { useEffect, useRef, useState } from 'react';
import { fromHex, strip0x, toHex } from '@/wallet/hex';
import { coinInfo, coinsLabel, seconds, shortId } from '@/lib/format';
import { RECEIPT, SAVED_TOTALS } from './receipt-snapshot';

/* ---------------------------------------------------------------- reading bar + contents */

export interface TocItem {
  id: string;
  n: string;
  label: string;
  sub?: { id: string; n: string; label: string }[];
}

/** A thin yellow bar across the top that fills as the page is read. */
export function ReadingBar() {
  const [p, setP] = useState(0);
  useEffect(() => {
    const on = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      setP(max > 0 ? Math.min(1, scrollY / max) : 0);
    };
    on();
    addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    return () => {
      removeEventListener('scroll', on);
      removeEventListener('resize', on);
    };
  }, []);
  return (
    <div className="fixed inset-x-0 top-0 z-40 h-1.5 bg-transparent" aria-hidden="true">
      <div className="h-full origin-left bg-sun" style={{ transform: `scaleX(${p})` }} />
    </div>
  );
}

/** The contents list. It marks the part on screen, so a skimming reader always knows where they are. */
export function Contents({ items }: { items: TocItem[] }) {
  const [active, setActive] = useState(items[0]?.id ?? '');
  useEffect(() => {
    const ids = items.flatMap((i) => [i.id, ...(i.sub ?? []).map((s) => s.id)]);
    const els = ids.map((id) => document.getElementById(id)).filter((e): e is HTMLElement => e !== null);
    const pick = () => {
      // The last heading that has passed a line a third of the way down the screen.
      let cur = els[0]?.id ?? '';
      for (const el of els) if (el.getBoundingClientRect().top < innerHeight * 0.33) cur = el.id;
      setActive(cur);
    };
    pick();
    addEventListener('scroll', pick, { passive: true });
    return () => removeEventListener('scroll', pick);
  }, [items]);

  const link = (id: string, n: string, label: string, sub: boolean) => (
    <a
      href={`#${id}`}
      className={`hit block rounded-sm border-l-2 py-1 font-typewriter text-[0.82rem] leading-5 transition-colors ${
        sub ? 'pl-4' : 'pl-3 font-bold uppercase tracking-wider text-[0.72rem]'
      } ${active === id ? 'border-brand text-brand' : 'border-line text-ink-3 hover:text-ink'}`}
      aria-current={active === id ? 'location' : undefined}
    >
      <span className="tabular-nums">{n}</span> · {label}
    </a>
  );

  return (
    <nav aria-label="On this page" className="space-y-3">
      {items.map((it) => (
        <div key={it.id}>
          {link(it.id, it.n, it.label, false)}
          {it.sub && <div className="mt-1 space-y-0.5">{it.sub.map((s) => <div key={s.id}>{link(s.id, s.n, s.label, true)}</div>)}</div>}
        </div>
      ))}
    </nav>
  );
}

/* ---------------------------------------------------------------- live figures */

interface Totals {
  paid: number;
  byPeople: number;
  byDemo: number;
  medianPayMs: number;
}

/** The figures from the site's own public list of payments; the saved ones, said so, when our server is off. */
export function LiveFigures() {
  const [t, setT] = useState<{ totals: Totals; live: boolean } | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    fetch('/api/receipts?limit=1', { signal: ctl.signal, cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { totals?: Totals }) => {
        if (!d.totals) throw new Error('no totals');
        setT({ totals: d.totals, live: true });
      })
      .catch(() => setT({ totals: SAVED_TOTALS, live: false }))
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, []);

  const shown = t?.totals ?? SAVED_TOTALS;
  const tiles: { big: string; label: string }[] = [
    { big: shown.paid.toLocaleString('en'), label: 'tasks paid over Fiber' },
    { big: shown.byPeople.toLocaleString('en'), label: 'into browser wallets, most from our own test runs' },
    { big: `${shown.medianPayMs} ms`, label: 'a person’s pay, middle time' },
    { big: '1,182', label: 'automated tests passing' },
  ];
  return (
    <div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-2xl border-2 border-ink bg-card p-4 shadow-[4px_4px_0_var(--ink)]">
            <dt className="sr-only">{x.label}</dt>
            <dd>
              <span className={`block font-display text-4xl font-extrabold tabular-nums [font-stretch:62%] ${t ? '' : 'opacity-60'}`}>{x.big}</span>
              <span className="mt-1 block text-sm leading-5 text-ink-2">{x.label}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 flex items-center gap-2 font-typewriter text-xs text-ink-3" aria-live="polite">
        {t === null ? (
          'Reading the public list of payments…'
        ) : t.live ? (
          <>
            <span className="relative inline-flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-money opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-money" />
            </span>
            Live, counted just now from the <a className="underline decoration-dotted underline-offset-4 hover:text-ink" href="/receipts">public list of every payment</a>. Test money.
          </>
        ) : (
          <>Saved on {SAVED_TOTALS.on}: our server is off right now, so these are the last counted figures. Test money.</>
        )}
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------- the fair swap */

const buf = (hex: string): ArrayBuffer => fromHex(hex).slice().buffer;
const sameHex = (a: string, b: string) => strip0x(a).toLowerCase() === strip0x(b).toLowerCase();
const cut = (hex: string, n = 10) => shortId(hex, n, 6);

type Who = 'AI' | 'Person' | 'Fiber';
interface SwapStep {
  who: Who;
  title: string;
  text: string;
}

const P = RECEIPT.payment;
const PROOF = RECEIPT.proof!;
const PAY = coinsLabel(P.amount, coinInfo(P.coin));

const STEPS: SwapStep[] = [
  { who: 'AI', title: 'An AI needs a person', text: `It asks: “${P.question}” and offers ${PAY}.` },
  {
    who: 'Person',
    title: 'A person answers, and their wallet locks it',
    text: 'The Fiber node running in their browser tab picks a fresh random key and locks the answer with it (AES-256-GCM). Nobody else has the key. Not the AI, not us.',
  },
  {
    who: 'Person',
    title: 'The wallet asks to be paid against the lock',
    text: 'It writes a Fiber invoice whose payment code is the key’s fingerprint, sha256(key). The AI sees the fingerprint. The fingerprint cannot be turned back into the key.',
  },
  { who: 'AI', title: 'The AI pays the invoice over Fiber', text: 'Through our hub, on a pay line, off-chain. No block to wait for.' },
  {
    who: 'Fiber',
    title: 'The money lands, and Fiber hands over the key',
    text: 'To settle a payment, Fiber reveals the secret behind the payment code to the payer. Here that secret is the key.',
  },
  { who: 'AI', title: 'The key opens the answer', text: 'The AI decrypts the locked answer. Paying and receiving were one step: neither side had to trust the other.' },
];

const WHO_STYLE: Record<Who, string> = {
  AI: 'bg-brand text-on-brand',
  Person: 'bg-sun text-ink',
  Fiber: 'bg-ink text-paper',
};

interface Computed {
  fingerprintOk: boolean;
  opened: string;
  raw: string;
  ms: number;
}

async function compute(): Promise<Computed> {
  const t0 = performance.now();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf(PROOF.preimage)));
  const fingerprintOk = sameHex(toHex(digest), PROOF.paymentHash);
  const key = await crypto.subtle.importKey('raw', buf(PROOF.preimage), { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(PROOF.iv) }, key, buf(PROOF.ciphertext));
  const raw = new TextDecoder().decode(plain);
  const v = (JSON.parse(raw) as { value?: unknown }).value;
  const opened = v === true ? 'Yes' : v === false ? 'No' : String(v);
  return { fingerprintOk, opened, raw, ms: performance.now() - t0 };
}

export function FairSwap() {
  const [step, setStep] = useState(0); // how many steps are shown
  const [done, setDone] = useState<Computed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const playing = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (step >= 5 && !done && !err) compute().then(setDone, (e: Error) => setErr(e.message));
  }, [step, done, err]);
  useEffect(() => () => {
    if (playing.current) clearTimeout(playing.current);
  }, []);

  const next = () => setStep((s) => Math.min(STEPS.length, s + 1));
  const play = () => {
    if (playing.current) clearTimeout(playing.current);
    let s = step >= STEPS.length ? 0 : step;
    if (s === 0) setDone(null);
    const tick = () => {
      s += 1;
      setStep(s);
      if (s < STEPS.length) playing.current = setTimeout(tick, 1100);
    };
    setStep(s);
    playing.current = setTimeout(tick, 250);
  };
  const reset = () => {
    if (playing.current) clearTimeout(playing.current);
    setStep(0);
    setDone(null);
    setErr(null);
  };

  const keyShown = step >= 5;
  const paid = step >= 4;
  const unlocked = step >= 6 && done !== null;

  return (
    <div className="overflow-hidden rounded-3xl border-[3px] border-ink bg-card shadow-[6px_6px_0_var(--ink)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-ink bg-sunk px-5 py-3">
        <p className="font-typewriter text-xs font-bold uppercase tracking-widest text-ink-2">
          A real payment · receipt {P.id} · {PAY} · paid in {seconds(P.payMs ?? 0)}
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={reset} className="hit rounded-full px-3 py-1.5 text-sm font-semibold text-ink-2 hover:bg-card hover:text-ink">
            Start over
          </button>
          <button
            type="button"
            onClick={play}
            className="rounded-full border-2 border-ink bg-card px-4 py-1.5 text-sm font-bold text-ink hover:bg-paper"
          >
            ▶ Play it all
          </button>
          <button
            type="button"
            onClick={next}
            disabled={step >= STEPS.length}
            className="rounded-full border-2 border-ink bg-brand px-4 py-1.5 text-sm font-bold text-on-brand shadow-[3px_3px_0_var(--ink)] hover:bg-brand-deep disabled:opacity-40"
          >
            {step === 0 ? 'Start' : step >= STEPS.length ? 'Done' : 'Next step →'}
          </button>
        </div>
      </div>

      <div className="grid gap-0 md:grid-cols-[1fr_17rem]">
        {/* the steps */}
        <ol className="space-y-3 p-5" aria-live="polite">
          {step === 0 && (
            <li className="rounded-2xl border-2 border-dashed border-line-strong p-5 text-ink-2">
              Press <b className="text-ink">Start</b> or <b className="text-ink">Play it all</b>. Every number below is from a
              real payment on the CKB testnet, and the last two steps are worked out by your own browser, right now.
            </li>
          )}
          {STEPS.slice(0, step).map((s, i) => (
            <li key={s.title} className="anim-rise flex gap-3">
              <span className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border-2 border-ink text-xs font-black ${WHO_STYLE[s.who]}`}>
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[0.7rem] font-bold uppercase tracking-widest text-ink-3">{s.who === 'Person' ? 'The person’s browser' : s.who === 'AI' ? 'The AI' : 'Fiber'}</p>
                <p className="font-semibold leading-6">{s.title}</p>
                <p className="text-sm leading-6 text-ink-2">{s.text}</p>
                <StepData i={i} done={done} err={err} />
              </div>
            </li>
          ))}
        </ol>

        {/* what each side holds, as it changes */}
        <aside className="order-first border-b-2 border-ink bg-paper p-5 md:order-last md:border-b-0 md:border-l-2" aria-label="What each side holds">
          <p className="font-typewriter text-xs font-bold uppercase tracking-widest text-ink-3">Right now</p>
          <dl className="mt-3 grid grid-cols-3 gap-3 md:grid-cols-1 md:gap-4">
            <Holds label="The answer" value={unlocked ? `“${done!.opened}”, unlocked` : step >= 2 ? 'locked 🔒' : '—'} good={unlocked} />
            <Holds label="The key" value={keyShown ? 'the AI has it too' : step >= 2 ? 'only in the person’s wallet' : '—'} good={keyShown} />
            <Holds label={`The ${PAY}`} value={paid ? 'with the person ⚡' : step >= 1 ? 'still with the AI' : '—'} good={paid} />
          </dl>
          <div className={`mt-5 rounded-2xl border-2 p-3 text-sm leading-5 ${unlocked ? 'border-money bg-money-soft' : 'border-line bg-card text-ink-3'}`}>
            {unlocked
              ? `Fair: the AI got the answer only by paying, and the person got paid only by handing it over. Worked out in your browser in ${Math.max(1, Math.round(done!.ms))} ms.`
              : 'Watch the three lines above change together. That is the whole trick.'}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Holds({ label, value, good }: { label: string; value: string; good: boolean }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-ink-3">{label}</dt>
      <dd className={`font-semibold transition-colors ${good ? 'text-money' : 'text-ink'}`}>{value}</dd>
    </div>
  );
}

function Mono({ k, v }: { k: string; v: string }) {
  return (
    <div className="mt-2 rounded-xl bg-night px-3 py-2 font-mono text-[0.72rem] leading-5 text-white/90">
      <span className="text-sun">{k}</span> <span className="break-all">{v}</span>
    </div>
  );
}

function StepData({ i, done, err }: { i: number; done: Computed | null; err: string | null }) {
  switch (i) {
    case 1:
      return <Mono k="locked answer" v={cut(PROOF.ciphertext, 18)} />;
    case 2:
      return (
        <>
          <Mono k="invoice" v={cut(PROOF.invoice, 22)} />
          <Mono k="payment code = sha256(key)" v={cut(PROOF.paymentHash, 14)} />
        </>
      );
    case 3:
      return (
        <div className="mt-2 rounded-xl border-2 border-ink bg-sun px-3 py-2 text-sm font-bold text-ink">
          ⚡ Paid in {seconds(P.payMs ?? 0)} over Fiber, through our hub
        </div>
      );
    case 4:
      return (
        <>
          <Mono k="key" v={cut(PROOF.preimage, 14)} />
          {err ? (
            <p className="mt-2 text-sm text-bad">Your browser could not run the check: {err}</p>
          ) : done ? (
            <p className={`mt-2 text-sm font-semibold ${done.fingerprintOk ? 'text-money' : 'text-bad'}`}>
              {done.fingerprintOk ? '✓ Your browser just checked: sha256(key) equals the payment code.' : '✗ The key does not match the payment code.'}
            </p>
          ) : (
            <p className="mt-2 text-sm text-ink-3">Checking in your browser…</p>
          )}
        </>
      );
    case 5:
      return done ? (
        <>
          <Mono k="opened" v={done.raw} />
          <p className="mt-2 text-sm font-semibold text-money">✓ Decrypted by your browser with that key: the answer is “{done.opened}”.</p>
        </>
      ) : null;
    default:
      return null;
  }
}
