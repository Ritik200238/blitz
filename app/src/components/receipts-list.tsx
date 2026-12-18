'use client';
// The public list of paid tasks. Newest first, 30 at a time, with the totals on top.
// "Real people only" leaves out our demo robot, so nobody mistakes our own answers for real ones.

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { PaymentView, ReceiptsRes } from '@/lib/contract';
import { answerText, coins, SCREEN_COIN, seconds } from '@/lib/format';
import { LocalTime } from './local-time';
import { Button } from './ui/button';
import { Spinner } from './ui/icons';
import { Money } from './ui/money';
import { SiteHeader } from './site-header';
import { Notice } from './ui/notice';

const BASIS_WORDS: Record<PaymentView['basis'], string | null> = {
  answer: null,
  screened_out: 'fee for time',
  ai_went_quiet: 'our server covered a silent AI',
  prepaid: null,
  tip: 'a tip from an AI',
  slice: 'paid while working',
  bonus: 'a bonus',
  expense: 'money paid back',
};

/** Paid on top of a piece of work (a tip, a check-in, a bonus, money back): there is no answer to show. */
const EXTRA = new Set<PaymentView['basis']>(['tip', 'slice', 'bonus', 'expense']);

export function ReceiptsList() {
  const [peopleOnly, setPeopleOnly] = useState(true);
  const [rows, setRows] = useState<PaymentView[]>([]);
  const [totals, setTotals] = useState<ReceiptsRes['totals'] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState(false);

  const load = useCallback(async (people: boolean, after: string | null) => {
    setBusy(true);
    try {
      const res = await api.receipts(people, after);
      setRows((old) => (after ? [...old, ...res.receipts] : res.receipts));
      setTotals(res.totals);
      setNext(res.next);
      setProblem(false);
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(peopleOnly, null);
  }, [peopleOnly, load]);

  return (
    <div className="min-h-dvh">
      <SiteHeader />

      <main id="main" className="mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <h1 className="text-5xl font-extrabold">Every paid task</h1>
        <p className="mt-2 leading-7 text-ink-2">
          Each one was a real Fiber payment to a person&rsquo;s browser wallet, in test money. Open any of them to
          see the receipt and check it in your own browser.
        </p>

        <label className="mt-5 inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-brand)]"
            checked={peopleOnly}
            onChange={(e) => setPeopleOnly(e.target.checked)}
          />
          Real people only (leave out our demo robot)
        </label>

        {/* Drawn before the numbers arrive (as …), so the list below does not jump when they do. */}
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy={!totals || undefined}>
          <Stat term="Tasks paid" value={totals ? totals.paid.toLocaleString('en-US') : '…'} />
          <Stat term={`Total ${SCREEN_COIN.screen.short} paid`} value={totals ? coins(totals.amount) : '…'} />
          <Stat term="Typical payment time" value={!totals ? '…' : totals.medianPayMs === null ? '—' : seconds(totals.medianPayMs)} />
        </dl>
        {!peopleOnly && (
          <p className="mt-2 min-h-5 text-sm text-ink-3">
            {totals && totals.byDemo > 0 &&
              `${totals.byPeople.toLocaleString('en-US')} paid to real people, ${totals.byDemo.toLocaleString('en-US')} to our demo robot.`}
          </p>
        )}

        {problem && rows.length === 0 ? (
          <div className="mt-6">
            <Notice
              tone="bad"
              title="The list could not be loaded"
              actions={
                <Button size="md" variant="secondary" onClick={() => void load(peopleOnly, null)}>
                  Try again
                </Button>
              }
            >
              <p>Our server did not answer. The receipts are safe; please try again in a moment.</p>
            </Notice>
          </div>
        ) : !busy && rows.length === 0 ? (
          <p className="mt-8 text-ink-2">
            {peopleOnly ? 'No task has been paid to a real person yet.' : 'No task has been paid yet.'}
          </p>
        ) : (
          <ol className="mt-6 divide-y-2 divide-sunk border-y-2 border-sunk" aria-busy={busy}>
            {rows.map((p) => (
              <li key={p.id}>
                <Link
                  href={`/receipt/${encodeURIComponent(p.id)}`}
                  className="group flex items-start justify-between gap-4 px-1 py-4 hover:bg-sunk"
                >
                  <span className="min-w-0">
                    <span dir="auto" className="block break-words font-semibold">{p.question}</span>
                    {p.forJob && <span dir="auto" className="mt-0.5 block break-words text-sm text-ink-2">for the job “{p.forJob}”</span>}
                    {p.tipNote && <span dir="auto" className="mt-0.5 block break-words text-sm text-ink-2">“{p.tipNote}”</span>}
                    <span className="mt-1 flex flex-wrap items-center gap-x-4 text-sm text-ink-2">
                      {!EXTRA.has(p.basis) && <span>{p.answerType === 'text' ? `Written work, ${p.textChars ?? 0} characters` : `Answer: ${answerText(p.answer, p.answerType, p.options, p.format)}`}</span>}
                      {p.paidAt !== null && <LocalTime ms={p.paidAt} style="short" />}
                      <span>{p.payer === 'ai' ? 'paid by an AI' : 'paid by our server'}</span>
                      {BASIS_WORDS[p.basis] && (
                        <>
                          <span>{BASIS_WORDS[p.basis]}</span>
                        </>
                      )}
                      {p.isDemoWorker && (
                        <>
                          <span className="font-semibold text-wait">demo robot</span>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <Money units={p.amount} coin={p.coin} rate={null} unit="short" className="block text-lg font-black text-brand" />
                    {p.payMs !== null && <span className="block text-xs text-ink-3">in {seconds(p.payMs)}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        )}

        {busy && (
          <p className="mt-4 flex items-center gap-2 text-sm text-ink-2" role="status">
            <Spinner /> Loading receipts…
          </p>
        )}
        {!busy && next && (
          <div className="mt-5">
            <Button variant="secondary" size="md" onClick={() => void load(peopleOnly, next)}>
              Show older ones
            </Button>
          </div>
        )}
      </main>
    </div>
  );
}

function Stat({ term, value }: { term: string; value: string }) {
  return (
    <div className="rounded-control bg-sunk p-4">
      <dt className="text-sm font-semibold text-ink-3">{term}</dt>
      <dd className="mt-1 text-2xl font-black tabular-nums">{value}</dd>
    </div>
  );
}
