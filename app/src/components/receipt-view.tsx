'use client';
// The public receipt for one payment: proof that a real task was paid, and how fast.
// Anyone with the link can read it; no wallet and no sign-in are involved.
// If the page was rendered while our server was unreachable, the browser keeps trying.

import { savedKey } from '@/app/ask/api';
import Link from 'next/link';
import { useEffect, useState, type ReactNode, useRef } from 'react';
import { api, hasSavedSession, isFailure } from '@/lib/api';
import type { PaymentView, ReceiptRes } from '@/lib/contract';
import { amountParts, answerText, coinInfo, coinsLabel, moneyNote, SCREEN_COIN, seconds, shortId, usdPerCoin } from '@/lib/format';
import { LocalTime } from './local-time';
import { ShareButton } from './share-button';
import { SwapCheck } from './swap-check';
import { SureMeter } from './sure-meter';
import { ButtonLink } from './ui/button';
import { Spinner } from './ui/icons';
import { SiteHeader } from './site-header';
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
  tip: "An AI, as a tip for a good answer, from its prepaid balance: our server's wallet paid the person",
  slice: "An AI, for one stretch of a job paid by the hour, at the person's check-in: held from its balance when it posted the job",
  bonus: 'An AI, as a bonus it approved on a job: held from its balance when it posted the job',
  expense: 'An AI, paying back money the person spent on a job, from a receipt photo: held from its balance when it posted the job',
} as const;

/** "$12.96 an hour" for this one task, next to what we aim for. Words only when there is a dollar value. */
function HourlyRow({ p }: { p: PaymentView }) {
  // The demo robot answers at once: its time and hourly pay would say nothing about a person's.
  if (p.isDemoWorker || p.workMs === null || p.workMs <= 0) return null;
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

  // A private receipt was drawn as a stranger sees it: ask once more with this browser's session, if it has one.
  const locked = receipt?.payment.private === true && receipt.payment.question === '';
  const askedAsOwner = useRef(false);
  useEffect(() => {
    if (!locked || askedAsOwner.current) return;
    askedAsOwner.current = true;
    const key = savedKey();
    void (async () => {
      const mine = hasSavedSession() ? await api.receipt(id) : null;
      if (mine && mine.payment.question !== '') return setReceipt(mine);
      const asked = key ? await api.receiptAsAsker(id, key) : null;
      if (asked) setReceipt(asked);
    })().catch(() => undefined);
  }, [id, locked]);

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
      <SiteHeader />

      <main id="main" className="mx-auto max-w-xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        {!receipt && <h1 className="sr-only">Receipt</h1>}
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
                  {receipt?.payment.isDemoWorker
                    ? 'This one was our demo robot, standing in while no person was online. People are paid the same way.'
                    : 'A real person did something for an AI that it could not do alone, and was paid for it, here, in about a second.'}
                </p>
                <div className="mt-4">
                  <ButtonLink href="/start">
                    Start earning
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
  // Written work on a public receipt: only its length. The words went to the AI that paid for them.
  const human = p.textChars !== undefined ? `Written work, ${p.textChars} characters. Only the AI that paid for it can read it.` : answerText(p.answer, p.answerType, p.options, p.format);
  const ai = p.aiGuess !== null ? answerText(p.aiGuess, p.answerType, p.options, p.format) : null;
  const agree = p.aiGuess !== null && p.aiGuess === p.answer;
  // Paid on top of a piece of work (a tip, a check-in, a bonus, money back): there is no question or answer to show.
  const extra = p.basis === 'tip' || p.basis === 'slice' || p.basis === 'bonus' || p.basis === 'expense';
  // A private question seen by a stranger: the payment, and nothing about what was asked.
  const locked = p.private === true && p.question === '';

  return (
    <article className="overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card" aria-labelledby="receipt-title">
      <div className="px-6 pb-8 pt-6 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="receipt-title" className="text-sm font-bold text-ink-2">
            Receipt
          </h1>
          <div className="flex flex-wrap gap-2 text-xs font-semibold">
            {p.isDemoWorker && (
              <span className="rounded-full border border-wait/40 bg-wait-soft px-2 py-0.5 text-wait">
                Demo robot: our own program answered, not a person
              </span>
            )}
            <span className="rounded-full border border-line-strong px-2 py-0.5 text-ink-2">{coinInfo(p.coin).usdPerCoin === 1 ? 'Test dollars' : 'Test money'}</span>
          </div>
        </div>

        {paid ? (
          <>
            <div className="-mx-6 mt-4 bg-sun px-6 py-6 sm:-mx-8 sm:px-8">
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-display text-7xl font-extrabold leading-[0.9] tabular-nums [font-stretch:62%] sm:text-8xl">
                +{big.num}
              </span>
              <span className="text-lg font-semibold">{big.word}</span>
              {big.usdText !== null && (
                <span className="text-sm text-ink-3">
                  ≈ <span className="tabular-nums">{big.usdText}</span>
                </span>
              )}
            </p>
            <p className="mt-2 text-2xl font-black tracking-tight">
              {p.payMs !== null ? (
                <>
                  Paid in <span className="tabular-nums">{seconds(p.payMs)}</span>
                </>
              ) : (
                'Paid'
              )}
            </p>
            {p.paidAt !== null && (
              <p className="mt-1 text-sm text-ink">
                <LocalTime ms={p.paidAt} />
              </p>
            )}
          </div>
          </>
        ) : (
          <div className="mt-4" role="status">
            <p className="text-2xl font-black tracking-tight">{unfinished?.title}</p>
            <p className="mt-1 text-ink-2">{unfinished?.text}</p>
            <p className="mt-2 text-sm text-ink-2">
              Amount: <span className="tabular-nums">{big.num}</span> {big.word}
              {big.usdText !== null && (
                <>
                  {' '}
                  ≈ <span className="tabular-nums">{big.usdText}</span>
                </>
              )}
            </p>
          </div>
        )}

        <div className="border-t-2 border-sunk mt-6 pt-5">
          {locked ? (
            <p className="leading-7 text-ink-2">
              A private question. Only the person who was paid and whoever asked can see what it was.
            </p>
          ) : extra ? (
            <>
              <p className="text-sm font-semibold text-ink-3">What it pays for</p>
              <p dir="auto" className="mt-1 break-words text-lg font-semibold leading-7">{p.question}</p>
              {p.forJob && (
                <p dir="auto" className="mt-1 break-words text-ink-2">
                  On the job “{p.forJob}”
                </p>
              )}
              {p.tipNote && (
                <>
                  <p className="mt-3 text-sm font-semibold text-ink-3">The AI&apos;s note</p>
                  <blockquote dir="auto" className="mt-1 break-words border-l-4 border-line-strong pl-3 leading-7">{p.tipNote}</blockquote>
                </>
              )}
            </>
          ) : (
          <>
          <p className="text-sm font-semibold text-ink-3">The question</p>
          <p dir="auto" className="mt-1 break-words text-lg font-semibold leading-7">{p.question}</p>

          <dl className={`mt-4 grid gap-3 ${ai !== null ? 'sm:grid-cols-2' : ''}`}>
            <div className="rounded-control bg-sunk p-3">
              <dt className="text-sm font-semibold text-ink-3">
                {p.isDemoWorker ? 'Our demo robot answered' : p.basis === 'screened_out' ? 'A person answered, after the task closed' : p.answerType === 'text' ? 'A person wrote it' : 'A person answered'}
              </dt>
              <dd className="mt-1 break-words text-lg font-semibold">{human}</dd>
            </div>
            {ai !== null && (
              <div className="rounded-control border-2 border-sunk p-3">
                <dt className="text-sm font-semibold text-ink-3">The AI had guessed</dt>
                <dd className="mt-1 break-words text-lg font-semibold text-ink-2">{ai}</dd>
              </div>
            )}
          </dl>
          {ai !== null && p.basis === 'answer' && !p.isDemoWorker && (
            <p className="mt-2 text-sm text-ink-2">
              {agree
                ? 'The person agreed with the AI, so the AI can now be sure.'
                : 'The person corrected the AI. That correction is what the AI paid for.'}
            </p>
          )}
          {p.sure && (
            <div className="mt-4">
              <SureMeter sure={p.sure} />
              {p.sure.skill !== null && (
                <p className="mt-2 text-sm text-ink-2">
                  {p.isDemoWorker
                    ? `Our demo robot's answer counted as ${Math.round(p.sure.skill * 100)}% likely right: the lowest weight we give anyone, close to a coin flip.`
                    : `This person's answer counted as ${Math.round(p.sure.skill * 100)}% likely right, from how their checked answers to this kind of question went. A new person starts near the crowd's average.`}
                </p>
              )}
            </div>
          )}
          </>
          )}
        </div>

        <dl className="border-t-2 border-sunk mt-6 space-y-2 pt-5 text-sm">
          <Row term="Paid by">{PAID_BY[p.basis === 'answer' && p.payer === 'ai' ? 'ai' : p.basis === 'answer' ? 'server' : p.basis]}</Row>
          <HourlyRow p={p} />
          {p.fee !== null && p.fee > 0 && (
            <Row term="Fee, paid by the payer">
              {coinsLabel(p.fee, coinInfo(p.coin))}
            </Row>
          )}
          {receipt.workerPubkey !== '' && (
            <Row term="Worker's wallet">
              <span className="font-typewriter font-bold" title={receipt.workerPubkey}>
                {shortId(receipt.workerPubkey, 8, 6)}
              </span>
            </Row>
          )}
          {p.paymentHash && (
            <Row term="Payment proof code">
              <span className="font-typewriter font-bold" title={p.paymentHash}>
                {shortId(p.paymentHash, 10, 6)}
              </span>
            </Row>
          )}
          <Row term="Receipt number">
            <span className="break-all font-typewriter font-bold">{p.id}</span>
          </Row>
        </dl>

        {paid && receipt.proof && <SwapCheck proof={receipt.proof} payment={p} workerPubkey={receipt.workerPubkey} />}

        {paid && (
          <div className="mt-6">
            <ShareButton
              path={`/receipt/${encodeURIComponent(p.id)}`}
              title="A real task, paid in about a second"
              text={p.isDemoWorker ? "A Blitz demo: our robot answered an AI's question and was paid in test money." : p.payMs !== null ? `A person answered an AI's question and was paid in ${seconds(p.payMs)}.` : "A person answered an AI's question and was paid."}
              label="Share this receipt"
            />
          </div>
        )}

        <p className="border-t-2 border-sunk mt-6 pt-4 text-xs leading-5 text-ink-3">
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
