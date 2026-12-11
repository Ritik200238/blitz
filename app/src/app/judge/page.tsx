'use client';
// The judge link: /judge?code=XXXX. Checks the code, saves it in this browser, says what a judge can do,
// and sends them to Start. A judge is a normal worker with a reserved budget and a read-only look inside;
// a judge is not an admin.
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { JudgeCodeCheckRes } from '../inside/judge-api';
import { ApiFailure, BTN_PRIMARY, BTN_SECOND, CARD, INPUT, LABEL, api, ckb, readJudgeCode, saveJudgeCode } from '../inside/client';
import { SiteHeader } from '@/components/site-header';

type Phase =
  | { step: 'checking' }
  | { step: 'ask'; problem: string | null }
  | { step: 'ready'; check: JudgeCodeCheckRes };

export default function JudgePage() {
  const [phase, setPhase] = useState<Phase>({ step: 'checking' });
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (code: string, fromLink: boolean) => {
    setBusy(true);
    try {
      const res = await api<JudgeCodeCheckRes>(`/inside/judge-code/${encodeURIComponent(code.trim())}`);
      if (res.valid && res.code) {
        saveJudgeCode(res.code); // the stored spelling, so every other page sends exactly this
        setPhase({ step: 'ready', check: res });
        // Take the code out of the address bar so it is not left in screenshots or shared links.
        if (fromLink) window.history.replaceState(null, '', '/judge');
      } else {
        setPhase({ step: 'ask', problem: 'This code is not valid. Check the link we sent you, or type the code again.' });
      }
    } catch (err) {
      setPhase({ step: 'ask', problem: err instanceof ApiFailure ? err.message : 'Could not check the code. Please try again.' });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get('code');
    const saved = readJudgeCode();
    if (fromLink) void check(fromLink, true);
    else if (saved) void check(saved, false);
    else setPhase({ step: 'ask', problem: null });
  }, [check]);

  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto flex w-full max-w-xl flex-col justify-center gap-6 px-5 py-10">
        <header>
          <h1 className="text-5xl font-extrabold text-ink">Try it yourself</h1>
        </header>

        {phase.step === 'checking' && <p className={`${CARD} text-ink-2`} role="status">Checking your judge code…</p>}

        {phase.step === 'ask' && (
          <form
            className={`${CARD} flex flex-col gap-4`}
            onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void check(typed, false); }}
          >
            {phase.problem && <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{phase.problem}</p>}
            <div>
              <label className={LABEL} htmlFor="judge-code">Your judge code</label>
              <input id="judge-code" className={`${INPUT} font-mono uppercase`} value={typed} onChange={(e) => setTyped(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} />
              <p className="mt-1 text-sm text-ink-3">It is in the private link we sent with our entry.</p>
            </div>
            <button type="submit" className={BTN_PRIMARY} disabled={busy || !typed.trim()}>{busy ? 'Checking…' : 'Check my code'}</button>
          </form>
        )}

        {phase.step === 'ask' && (
          <nav aria-label="Try without a code" className="flex flex-col gap-1 text-ink-2">
            <p className="font-semibold text-ink">No code? You can still try it.</p>
            <p><Link href="/guide" className="font-semibold underline underline-offset-2">The 3-minute guide</Link>: what to press and how to check it.</p>
            <p><Link href="/ai" className="font-semibold underline underline-offset-2">Be the AI</Link>: press a ready-made question and watch it get paid for.</p>
            <p><Link href="/start" className="font-semibold underline underline-offset-2">Do tasks</Link>: pass a short test and get paid.</p>
            <p><Link href="/receipts" className="font-semibold underline underline-offset-2">Receipts</Link>: check any past payment in your own browser.</p>
          </nav>
        )}

        {phase.step === 'ready' && (
          <>
            <section className={`${CARD} flex flex-col gap-4`}>
              <p className="text-sm text-money font-semibold" role="status">
                Your code works{phase.check.label ? ` (${phase.check.label})` : ''}. It is saved in this browser.
              </p>
              <ol className="flex flex-col gap-3 text-ink">
                <li><span className="font-semibold">1. Do a real task and get paid.</span> <span className="text-ink-2">Pass a short test, answer one task, and watch the pay arrive in about a second.</span></li>
                <li><span className="font-semibold">2. Be the AI.</span> <span className="text-ink-2">Ask a question, set the most you will pay, and see a person&apos;s answer unlock when you pay.</span></li>
                <li><span className="font-semibold">3. Look inside.</span> <span className="text-ink-2">Watch live payments, pay lines and the safety watcher. You can look at everything and change nothing.</span></li>
              </ol>
              <dl className="grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
                <div><dt className="text-ink-3">Budget kept for you</dt><dd className="tabular-nums text-base text-ink">{ckb(phase.check.budget)}</dd></div>
                <div><dt className="text-ink-3">Still left</dt><dd className={`tabular-nums text-base ${phase.check.left > 0 ? 'text-money' : 'text-bad'}`}>{ckb(phase.check.left)}</dd></div>
              </dl>
              {phase.check.left <= 0 && (
                <p className="rounded-control bg-wait-soft px-3 py-2 text-sm text-wait">This code&apos;s budget is used up. You can still do tasks and look inside; asking as the AI needs budget. Tell us and we will add more.</p>
              )}
              <p className="text-sm text-ink-3">All money here is test money. Use a computer with Chrome: your wallet is made inside this browser.</p>
            </section>
            <Link href="/start" className={`${BTN_PRIMARY} h-13 text-base`}>Start</Link>
            <nav className="flex gap-3" aria-label="Other things to try">
              <Link href="/ai" className={`${BTN_SECOND} flex-1`}>Be the AI</Link>
              <Link href="/inside" className={`${BTN_SECOND} flex-1`}>Look inside</Link>
            </nav>
          </>
        )}
      </main>
    </>
  );
}
