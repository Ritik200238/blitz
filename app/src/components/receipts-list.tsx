'use client';
// The public list of paid tasks. Newest first, 30 at a time, with the totals on top.
// "Real people only" leaves out our demo worker, so nobody mistakes our own answers for real ones.

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { PaymentView, ReceiptsRes } from '@/lib/contract';
import { answerText, coins, seconds } from '@/lib/format';
import { LocalTime } from './local-time';
import { Button } from './ui/button';
import { ArrowRightIcon, BoltMark, Spinner } from './ui/icons';
import { Notice } from './ui/notice';

const BASIS_WORDS: Record<PaymentView['basis'], string | null> = {
  answer: null,
  screened_out: 'fee for time',
  ai_went_quiet: 'our server covered a silent AI',
  prepaid: null,
};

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
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-1.5 rounded-control font-display text-lg font-bold tracking-tight">
            <BoltMark className="size-5 text-money" />
            Blitz
          </Link>
          <p className="text-sm text-ink-3">Help AI, get paid in 1 second</p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <h1 className="font-display text-3xl font-bold tracking-tight">Every paid task</h1>
        <p className="mt-2 leading-7 text-ink-2">
          Each one was a real Fiber payment to a person&rsquo;s browser wallet, in practice money. Open any of them to
          see the receipt and check it in your own browser.
        </p>

        <label className="mt-5 inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-money)]"
            checked={peopleOnly}
            onChange={(e) => setPeopleOnly(e.target.checked)}
          />
          Real people only (leave out our demo worker)
        </label>

        {totals && (
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat term="Tasks paid" value={totals.paid.toLocaleString('en-US')} />
            <Stat term="Practice coins paid" value={coins(totals.amount)} />
            <Stat term="Middle payment time" value={totals.medianPayMs === null ? '—' : seconds(totals.medianPayMs)} />
          </dl>
        )}
        {totals && !peopleOnly && totals.byDemo > 0 && (
          <p className="mt-2 text-sm text-ink-3">
            {totals.byPeople.toLocaleString('en-US')} paid to real people, {totals.byDemo.toLocaleString('en-US')} to our
            demo worker.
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
          <ol className="mt-6 divide-y divide-line border-y border-line" aria-busy={busy}>
            {rows.map((p) => (
              <li key={p.id}>
                <Link
                  href={`/receipt/${encodeURIComponent(p.id)}`}
                  className="group flex items-start justify-between gap-4 px-1 py-4 hover:bg-sunk"
                >
                  <span className="min-w-0">
                    <span className="block break-words font-semibold">{p.question}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-ink-2">
                      <span>Answer: {answerText(p.answer, p.answerType, p.options)}</span>
                      <span aria-hidden="true">·</span>
                      {p.paidAt !== null && <LocalTime ms={p.paidAt} style="short" />}
                      <span aria-hidden="true">·</span>
                      <span>{p.payer === 'ai' ? 'paid by an AI' : 'paid by our server'}</span>
                      {BASIS_WORDS[p.basis] && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{BASIS_WORDS[p.basis]}</span>
                        </>
                      )}
                      {p.isDemoWorker && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-wait">demo worker</span>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-mono font-semibold tabular-nums">{coins(p.amount)}</span>
                    {p.payMs !== null && <span className="block text-xs text-ink-3">in {seconds(p.payMs)}</span>}
                  </span>
                  <ArrowRightIcon className="mt-1 size-4 shrink-0 text-ink-3 group-hover:text-ink" />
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
    <div className="rounded-control border border-line p-3">
      <dt className="text-xs font-semibold uppercase tracking-wider text-ink-3">{term}</dt>
      <dd className="mt-1 font-mono text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
