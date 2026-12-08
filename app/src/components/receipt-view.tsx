'use client';
// The public receipt for one payment: proof that a real task was paid, and how fast.
// Anyone with the link can read it; no wallet and no sign-in are involved.
// If the page was rendered while our server was unreachable, the browser keeps trying.

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api, hasSavedSession, isFailure } from '@/lib/api';
import type { PaymentView, ReceiptRes } from '@/lib/contract';
import { amountParts, answerText, coinInfo, coinsLabel, moneyNote, SCREEN_COIN, seconds, shortId, usdPerCoin } from '@/lib/format';
import { LocalTime } from './local-time';
import { ShareButton } from './share-button';
import { SwapCheck } from './swap-check';
import { ButtonLink } from './ui/button';
import { ArrowRightIcon, BoltMark, Spinner } from './ui/icons';
import { Notice } from './ui/notice';

interface ReceiptViewProps {
  id: string;
  initial: ReceiptRes | null;
  /** The server already told us this receipt does not exist. */
  missing: boolean;
  /** Dollars per whole pay coin, if the server render could get it. */
  rate: number | null;
}

const PAID_BY = {
  ai: 'An AI, through our server',
  server: 'Our server (a Blitz task)',
  // PRD feature 15: the person did the work, so silence from the AI does not cost them their pay.
  ai_went_quiet: 'Our server, because the AI that asked did not pay in time',
  // PRD feature 14
  screened_out: 'Our server: a fee for the time, because the task closed while the person was on it',
  prepaid: "An AI, from its prepaid balance: our server's wallet paid the person",
} as const;

/** "$12.96 an hour" for this one task, next to what we aim for. Words only when there is a dollar value. */
function HourlyRow({ p }: { p: PaymentView }) {
  if (p.workMs === null || p.workMs <= 0) return null;
  const work = seconds(p.workMs);
  if (p.hourlyUsd === null) {
    return <Row term="Time spent">{work}</Row>;
  }
  // A coin without a fixed dollar value (CKB) is priced from the market figure in our settings.
  const marketPriced = coinInfo(p.coin).usdPerCoin !== 1;
  const above = p.hourlyUsd >= p.minimumHourlyUsd;
  return (
    <Row term="Hourly pay for this task">
      <span className={above ? 'text-money' : undefined}>
        about ${p.hourlyUsd.toFixed(2)} an hour
      </span>
      <span className="block text-xs font-normal text-ink-3">
        {work} of work{marketPriced ? ', at the real CKB price' : ', in test dollars'}. We aim for at least ${p.minimumHourlyUsd.toFixed(2)} an hour.
      </span>
    </Row>
  );
}

const UNFINISHED: Record<Exclude<PaymentView['state'], 'paid'>, { title: string; text: string }> = {
  awaiting_channel: {
    title: 'Not paid yet',
    text: "The answer passed its check. The pay is waiting for the worker's pay line to be ready.",
  },
  awaiting_invoice: { title: 'Being paid', text: 'The answer passed its check and the payment is being prepared.' },
  invoiced: { title: 'Being paid', text: 'The answer passed its check and the payment is on its way.' },
  paying: { title: 'Being paid', text: 'The answer passed its check and the payment is on its way.' },
  failed: { title: 'Payment failed', text: 'The answer passed its check, but the payment did not go through.' },
};

export function ReceiptView({ id, initial, missing: missingAtFirst, rate: rateAtFirst }: ReceiptViewProps) {
  const [receipt, setReceipt] = useState(initial);
  const [missing, setMissing] = useState(missingAtFirst);
  const [rate, setRate] = useState(rateAtFirst);
  const [isWorker, setIsWorker] = useState(false);
  useEffect(() => setIsWorker(hasSavedSession()), []);

  // Keep asking while there is nothing to show, or while the payment has not finished.
  const state = receipt?.payment.state ?? null;
  const settled = state === 'paid' || state === 'failed';
  useEffect(() => {
    if (missing || settled) return;
    let alive = true;
    const pull = async () => {
      try {
        const res = await api.receipt(id);
        if (alive) setReceipt(res);
      } catch (e) {
        if (alive && isFailure(e, 'not_found')) setMissing(true);
      }
    };
    if (!receipt) void pull();
    const timer = setInterval(() => void pull(), 2_500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id, missing, settled, receipt]);

  useEffect(() => {
    if (rate !== null) return;
    let alive = true;
    api
      .config()
      .then((c) => alive && setRate(usdPerCoin(SCREEN_COIN, c)))
      .catch(() => undefined); // no rate: the receipt simply shows coins only
    return () => {
      alive = false;
    };
  }, [rate]);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-1.5 rounded-control font-display text-lg font-bold tracking-tight">
            <BoltMark className="size-5 text-money" />
            Blitz
          </Link>
          <Link href="/receipts" className="rounded-control text-sm font-medium text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink">
            Every paid task
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        {missing ? (
          <Notice
            tone="info"
            title="We could not find that receipt"
            actions={
              <ButtonLink href="/" variant="secondary" size="md">
                Go to the first page
              </ButtonLink>
            }
          >
            <p>The link may be cut short or mistyped. Check it and try again.</p>
          </Notice>
        ) : !receipt ? (
          <div role="status" className="flex items-center gap-2 text-ink-2">
            <Spinner />
            Loading the receipt. If our server is busy this can take a few seconds; the page keeps trying.
          </div>
        ) : (
          <Slip receipt={receipt} rate={rate} />
        )}

        {!missing && (
          <div className="mt-10">
            {isWorker ? (
              <ButtonLink href="/earnings" variant="secondary">
                Back to your earnings
              </ButtonLink>
            ) : (
              <>
                <p className="text-ink-2">
                  A real person did something for an AI that it could not do alone, and was paid for it, here, in about a second.
                </p>
                <div className="mt-4">
                  <ButtonLink href="/start">
                    Start earning
                    <ArrowRightIcon />
                  </ButtonLink>
                </div>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function Slip({ receipt, rate }: { receipt: ReceiptRes; rate: number | null }) {
  const p = receipt.payment;
  const big = amountParts(p.amount, coinInfo(p.coin), rate);
  const paid = p.state === 'paid';
  const unfinished = p.state === 'paid' ? null : UNFINISHED[p.state];
  const human = answerText(p.answer, p.answerType, p.options);
  const ai = p.aiGuess !== null ? answerText(p.aiGuess, p.answerType, p.options) : null;
  const agree = p.aiGuess !== null && p.aiGuess === p.answer;

  return (
    <article className="slip-wrap" aria-labelledby="receipt-title">
      <div className="slip px-6 pb-10 pt-6 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="receipt-title" className="text-xs font-bold uppercase tracking-widest text-ink-2">
            Receipt
          </h1>
          <div className="flex flex-wrap gap-2 text-xs font-semibold">
            {p.isDemoWorker && (
              <span className="rounded-full border border-wait/40 bg-wait-soft px-2 py-0.5 text-wait">
                Demo worker: answered by our own demo account, not a member of the public
              </span>
            )}
            <span className="rounded-full border border-line-strong px-2 py-0.5 text-ink-2">{coinInfo(p.coin).usdPerCoin === 1 ? 'Test dollars' : 'Practice money'}</span>
          </div>
        </div>

        {paid ? (
          <>
            <p className="mt-4 flex flex-wrap items-baseline gap-x-3">
              <span className="font-mono text-5xl font-semibold tracking-tight text-money tabular-nums sm:text-6xl">
                +{big.num}
              </span>
              <span className="text-lg font-semibold">{big.word}</span>
              {big.usdText !== null && (
                <span className="text-sm text-ink-3">
                  ≈ <span className="font-mono tabular-nums">{big.usdText}</span>
                </span>
              )}
            </p>
            <p className="mt-2 font-display text-2xl font-bold tracking-tight">
              {p.payMs !== null ? (
                <>
                  Paid in <span className="tabular-nums">{seconds(p.payMs)}</span>
                </>
              ) : (
                'Paid'
              )}
            </p>
            {p.paidAt !== null && (
              <p className="mt-1 text-sm text-ink-2">
                <LocalTime ms={p.paidAt} />
              </p>
            )}
          </>
        ) : (
          <div className="mt-4" role="status">
            <p className="font-display text-2xl font-bold tracking-tight">{unfinished?.title}</p>
            <p className="mt-1 text-ink-2">{unfinished?.text}</p>
            <p className="mt-2 text-sm text-ink-2">
              Amount: <span className="font-mono tabular-nums">{big.num}</span> {big.word}
              {big.usdText !== null && (
                <>
                  {' '}
                  ≈ <span className="font-mono tabular-nums">{big.usdText}</span>
                </>
              )}
            </p>
          </div>
        )}

        <div className="slip-rule mt-6 pt-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-3">The question</p>
          <p className="mt-1 break-words text-lg font-semibold leading-7">{p.question}</p>

          <dl className={`mt-4 grid gap-3 ${ai !== null ? 'sm:grid-cols-2' : ''}`}>
            <div className="rounded-control border border-ink bg-card p-3">
              <dt className="text-xs font-semibold uppercase tracking-wider text-ink-3">
                {p.basis === 'screened_out' ? 'A person answered, after the task closed' : 'A person answered'}
              </dt>
              <dd className="mt-1 break-words text-lg font-semibold">{human}</dd>
            </div>
            {ai !== null && (
              <div className="rounded-control border border-line p-3">
                <dt className="text-xs font-semibold uppercase tracking-wider text-ink-3">The AI had guessed</dt>
                <dd className="mt-1 break-words text-lg font-semibold text-ink-2">{ai}</dd>
              </div>
            )}
          </dl>
          {ai !== null && p.basis === 'answer' && (
            <p className="mt-2 text-sm text-ink-2">
              {agree
                ? 'The person agreed with the AI, so the AI can now be sure.'
                : 'The person corrected the AI. That correction is what the AI paid for.'}
            </p>
          )}
        </div>

        <dl className="slip-rule mt-6 space-y-2 pt-5 text-sm">
          <Row term="Paid by">{PAID_BY[p.basis === 'answer' && p.payer === 'ai' ? 'ai' : p.basis === 'answer' ? 'server' : p.basis]}</Row>
          <HourlyRow p={p} />
          {p.fee !== null && p.fee > 0 && (
            <Row term="Fee, paid by the payer">
              {coinsLabel(p.fee, coinInfo(p.coin))}
            </Row>
          )}
          <Row term="Worker's wallet">
            <span className="font-mono" title={receipt.workerPubkey}>
              {shortId(receipt.workerPubkey, 8, 6)}
            </span>
          </Row>
          {p.paymentHash && (
            <Row term="Payment proof code">
              <span className="font-mono" title={p.paymentHash}>
                {shortId(p.paymentHash, 10, 6)}
              </span>
            </Row>
          )}
          <Row term="Receipt number">
            <span className="break-all font-mono">{p.id}</span>
          </Row>
        </dl>

        {paid && receipt.proof && <SwapCheck proof={receipt.proof} payment={p} workerPubkey={receipt.workerPubkey} />}

        {paid && (
          <div className="mt-6">
            <ShareButton
              path={`/receipt/${encodeURIComponent(p.id)}`}
              title="A real task, paid in about a second"
              text={p.payMs !== null ? `A person answered an AI's question and was paid in ${seconds(p.payMs)}.` : "A person answered an AI's question and was paid."}
              label="Share this receipt"
            />
          </div>
        )}

        <p className="slip-rule mt-6 pt-4 text-xs leading-5 text-ink-3">
          {moneyNote(coinInfo(p.coin))}
        </p>
      </div>
    </article>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5">
      <dt className="text-ink-2">{term}</dt>
      <dd className="min-w-0 text-right font-medium">{children}</dd>
    </div>
  );
}
