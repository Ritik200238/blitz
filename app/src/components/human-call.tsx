'use client';
// The front page's "human call", as a field report: an AI agent asks for something only a person can do,
// a person takes it, the answer comes back locked, the payment lands (the PAID stamp), the answer unlocks.
//
// Honesty rules for this screen:
//  - The calls are EXAMPLES, labelled as a replay. We do not know where real workers are, so we never
//    show a real call at a made-up place, and the distances below belong to the examples only.
//  - The only time shown is one we really measured: an AI-to-person payment on testnet (REAL_PAY_MS).
//  - People online comes live from our server (useAskEstimate).

import { useEffect, useState } from 'react';
import { speedWords, useAskEstimate } from './speed-estimate';

/** Measured on CKB testnet: AI node -> our hub -> a worker's browser wallet (README, live results). */
const REAL_PAY_MS = 527;

export type Scene = 'door' | 'shelf' | 'flood' | 'voice';

interface ExampleCall {
  from: string;
  near: string;
  q: string;
  scene: Scene;
  lines: [string, string][];
}

/** Things an AI cannot do by itself (docs/plan-reconcept.md section 3). */
const EXAMPLE_CALLS: ExampleCall[] = [
  {
    from: 'AI travel agent',
    near: 'Rua Augusta, São Paulo',
    q: 'Is the pharmacy on Rua Augusta open right now? Photo of the door.',
    scene: 'door',
    lines: [['Taken by', 'a person 1.2 km away'], ['Answer', 'YES · photo attached'], ['Check', 'photo is fresh · passed']],
  },
  {
    from: 'AI shopping agent',
    near: 'Surulere, Lagos',
    q: 'Shelf price of 1 kg rice at this store today?',
    scene: 'shelf',
    lines: [['Taken by', 'a person 300 m away'], ['Answer', '₦ 1,850 · photo attached'], ['Check', '2 people agree · passed']],
  },
  {
    from: 'AI logistics agent',
    near: 'Kemang, Jakarta',
    q: 'Is this street flooded right now? Photo.',
    scene: 'flood',
    lines: [['Taken by', 'a person 600 m away'], ['Answer', 'YES · photo attached'], ['Check', 'photo is fresh · passed']],
  },
  {
    from: 'AI ad agent',
    near: 'Tamil speakers',
    q: 'Does this Tamil ad sound natural, or machine-made?',
    scene: 'voice',
    lines: [['Taken by', '3 native speakers'], ['Answer', 'machine-made (3 of 3)'], ['Check', 'majority · passed']],
  },
];

/** Simple drawn scenes (no photos of real places, no hotlinked images). */
export function SceneArt({ scene }: { scene: Scene }) {
  const common = { viewBox: '0 0 300 170', preserveAspectRatio: 'xMidYMid slice', className: 'size-full', 'aria-hidden': true } as const;
  const mono = 'var(--font-plex), monospace';
  if (scene === 'door')
    return (
      <svg {...common}>
        <rect width="300" height="170" fill="#c9b99b" />
        <rect x="40" y="20" width="220" height="150" fill="#8a7a62" />
        <rect x="60" y="45" width="85" height="125" fill="#3d5a4a" />
        <rect x="155" y="45" width="85" height="125" fill="#3d5a4a" />
        <rect x="78" y="72" width="50" height="22" fill="#e8f2d8" />
        <text x="103" y="88" fontSize="13" textAnchor="middle" fontFamily={mono} fontWeight="600" fill="#1f6b3a">
          OPEN
        </text>
        <rect x="60" y="22" width="180" height="18" fill="#2f7a4f" />
        <text x="150" y="35" fontSize="11" textAnchor="middle" fill="#fff" fontFamily={mono}>
          PHARMACY +
        </text>
      </svg>
    );
  if (scene === 'shelf')
    return (
      <svg {...common}>
        <rect width="300" height="170" fill="#d8ccb3" />
        <rect x="0" y="60" width="300" height="8" fill="#7c6a4e" />
        <rect x="0" y="130" width="300" height="8" fill="#7c6a4e" />
        <g fill="#efe4c8" stroke="#a8946f">
          {[10, 70, 130, 190, 250].map((x) => (
            <g key={x}>
              <rect x={x} y="18" width="44" height="42" />
              <rect x={x} y="88" width="44" height="42" />
            </g>
          ))}
        </g>
        <rect x="124" y="139" width="58" height="22" fill="#f3d36b" />
        <text x="153" y="155" fontSize="12" textAnchor="middle" fontFamily={mono} fontWeight="600">
          ₦ 1,850
        </text>
      </svg>
    );
  if (scene === 'flood')
    return (
      <svg {...common}>
        <rect width="300" height="170" fill="#9fb0b5" />
        <rect x="0" y="30" width="80" height="90" fill="#6d7b7e" />
        <rect x="220" y="20" width="80" height="100" fill="#5f6d70" />
        <rect y="105" width="300" height="65" fill="#58717a" />
        <path d="M0 115 Q25 108 50 115 T100 115 T150 115 T200 115 T250 115 T300 115" stroke="#c6d6d9" strokeWidth="2" fill="none" />
        <path d="M0 132 Q25 125 50 132 T100 132 T150 132 T200 132 T250 132 T300 132" stroke="#c6d6d9" strokeWidth="2" fill="none" opacity=".6" />
        <rect x="120" y="92" width="50" height="22" fill="#2c3a3e" />
      </svg>
    );
  return (
    <svg {...common}>
      <rect width="300" height="170" fill="#e3c9a3" />
      <rect x="40" y="30" width="220" height="90" rx="10" fill="#fff8ea" stroke="#1d1a16" strokeWidth="2" />
      <path d="M80 120 L70 145 L105 120 Z" fill="#fff8ea" stroke="#1d1a16" strokeWidth="2" />
      <text x="150" y="70" fontSize="20" textAnchor="middle" fill="#1d1a16">
        புதிய சுவை!
      </text>
      <text x="150" y="100" fontSize="12" textAnchor="middle" fontFamily={mono} fill="#635b4f">
        natural? machine-made?
      </text>
    </svg>
  );
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** What is on the receipt right now. */
interface View {
  call: number;
  q: string; // question typed so far
  lines: number; // how many result lines are shown
  typed: string; // the newest line's value, typed so far
  photo: boolean;
  paid: boolean;
}

const full = (call: number): View => ({ call, q: EXAMPLE_CALLS[call].q, lines: 3, typed: EXAMPLE_CALLS[call].lines[2][1], photo: true, paid: true });

export function HumanCall() {
  const reduced = useReducedMotion();
  const [view, setView] = useState<View>(full(0));
  const estimate = useAskEstimate(null);

  useEffect(() => {
    if (reduced) {
      // No motion: show finished receipts, changing slowly.
      let call = 0;
      setView(full(0));
      const t = setInterval(() => {
        call = (call + 1) % EXAMPLE_CALLS.length;
        setView(full(call));
      }, 6000);
      return () => clearInterval(t);
    }
    let stopped = false;
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    (async () => {
      for (let call = 0; !stopped; call = (call + 1) % EXAMPLE_CALLS.length) {
        const c = EXAMPLE_CALLS[call];
        let v: View = { call, q: '', lines: 0, typed: '', photo: false, paid: false };
        setView(v);
        for (const ch of c.q) {
          if (stopped) return;
          v = { ...v, q: v.q + ch };
          setView(v);
          await wait(22);
        }
        for (let i = 0; i < 3; i++) {
          await wait(550);
          if (stopped) return;
          v = { ...v, lines: i + 1, typed: '' };
          setView(v);
          for (const ch of c.lines[i][1]) {
            if (stopped) return;
            v = { ...v, typed: v.typed + ch };
            setView(v);
            await wait(16);
          }
          if (i === 1) {
            v = { ...v, photo: true };
            setView(v);
          }
        }
        await wait(500);
        if (stopped) return;
        setView({ ...v, paid: true });
        await wait(2800);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [reduced]);

  const c = EXAMPLE_CALLS[view.call];
  const words = estimate ? speedWords(estimate) : null;
  const payS = (REAL_PAY_MS / 1000).toFixed(3);

  return (
    <div className="mx-auto w-full max-w-[26rem]">
      <div className="slip-wrap -rotate-1">
        <div className="slip relative px-5 pb-9 pt-6">
          <span className="absolute -top-3 left-1/2 h-6 w-28 -translate-x-1/2 -rotate-3 bg-tape/85" aria-hidden="true" />
          <p className="text-center font-mono text-xs font-semibold tracking-[0.2em]">FIELD REQUEST · REPLAY</p>
          <div className="slip-rule my-2.5" />
          <dl className="font-mono text-[0.8125rem] leading-6">
            <div className="flex justify-between gap-3">
              <dt>FROM</dt>
              <dd className="text-right">{c.from}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>NEAR</dt>
              <dd className="text-right">{c.near}</dd>
            </div>
          </dl>
          <p className="mt-2 min-h-[2.7em] font-display text-[1.2rem] font-medium leading-snug">{view.q}</p>
          <div className="my-2.5 h-[7.5rem] overflow-hidden bg-sunk sepia-[.25]">{view.photo && <SceneArt scene={c.scene} />}</div>
          <dl className="font-mono text-[0.8125rem] leading-6">
            {c.lines.map(([label, value], i) => (
              <div key={label} className="flex min-h-6 justify-between gap-3">
                <dt className="uppercase">{i < view.lines ? label : ''}</dt>
                <dd className="text-right">{i < view.lines - 1 ? value : i === view.lines - 1 ? view.typed : ''}</dd>
              </div>
            ))}
          </dl>
          <div className="slip-rule my-2.5" />
          <div className="flex justify-between gap-3 font-mono text-[0.8125rem]">
            <span>PAID TO PERSON</span>
            <span className="font-semibold text-money">{view.paid ? `${payS} s` : '—'}</span>
          </div>
          <div
            className="stamp absolute -bottom-2 right-4 border-[3px] border-stamp bg-card/60 px-2.5 py-1 text-center font-mono text-[0.95rem] font-semibold text-stamp"
            data-hit={view.paid}
            aria-hidden="true"
          >
            PAID
            <small className="block text-[0.625rem] tracking-[0.12em]">IN {payS} s</small>
          </div>
        </div>
      </div>
      <p className="mt-5 text-xs leading-5 text-ink-3">
        A replay of example requests. The pay time is the one we really measured: an AI paying a person on testnet took {REAL_PAY_MS} ms.
      </p>
      {words && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-ink-2" aria-live="polite">
          <span className={`size-2 rounded-full ${estimate && estimate.peopleOnline > 0 ? 'anim-breathe bg-money' : 'bg-line-strong'}`} aria-hidden="true" />
          Live: {words.online}
        </p>
      )}
    </div>
  );
}
