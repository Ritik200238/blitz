'use client';
// The one moment of delight in the product: the money arrives, with the measured time.
// The bar crosses the panel in exactly the time the payment took (PaymentView.payMs),
// so "0.4 s" is not just a number, it is something the person just watched happen.
// Capped at 1.5 s: a payment our server picked up again after a restart can measure minutes, and the
// check mark must not wait that long. The words below still say the real time.

import Link from 'next/link';
import { useEffect, type CSSProperties } from 'react';
import type { PaymentView } from '@/lib/contract';
import { amountParts, coinInfo, seconds } from '@/lib/format';
import { ReceiptIcon } from './ui/icons';

export function PaidMoment({ payment, rate }: { payment: PaymentView; rate: number | null }) {
  const big = amountParts(payment.amount, coinInfo(payment.coin), rate);
  const payMs = payment.payMs;
  const style = { '--pay-ms': `${Math.min(1500, Math.max(80, payMs ?? 300))}ms` } as CSSProperties;
  // One short buzz as the money lands, where the phone can (Android; iPhones' browsers have no vibration), the way
  // a card payment confirms itself. Not for people who asked their device for less motion.
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    navigator.vibrate(25);
  }, []);
  return (
    <div className="anim-pop overflow-hidden rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card" style={style}>
      <div className="bg-sun px-6 pb-6 pt-7 sm:px-8">
        <div className="flex items-start justify-between gap-4">
          <p className="font-bold">Paid</p>
          <svg viewBox="0 0 24 24" className="size-8" aria-hidden="true">
            <path
              className="tick-path"
              d="M5 12.5l4.5 4.5L19 7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <p className="mt-1 flex flex-wrap items-baseline gap-x-3" role="status">
          <span className="font-display text-8xl font-extrabold leading-[0.85] tabular-nums [font-stretch:62%] sm:text-9xl">+{big.num}</span>
          <span className="text-lg font-bold">{big.word}</span>
          {big.usdText !== null && (
            <span className="text-sm">
              ≈ <span className="tabular-nums">{big.usdText}</span>
            </span>
          )}
        </p>

        <div className="mt-5 h-2 overflow-hidden rounded-full bg-ink/15" aria-hidden="true">
          <div className="sweep-fill h-full rounded-full bg-ink" />
        </div>
        <p className="mt-3 font-typewriter text-xl font-bold">
          {payMs !== null ? (
            <>
              Paid in <span className="tabular-nums">{seconds(payMs)}</span>
            </>
          ) : (
            'Paid'
          )}
        </p>
      </div>
      <div className="px-6 py-5 sm:px-8">
        <p className="text-ink-2">
          {payment.basis === 'tip'
            ? 'An AI liked your answer and sent you a tip. The money is in your wallet now.'
            : payment.basis === 'slice'
            ? 'Paid for this stretch of your work, the moment you checked in. The money is in your wallet now.'
            : payment.basis === 'bonus'
            ? 'The AI approved your bonus. The money is in your wallet now.'
            : payment.basis === 'expense'
            ? 'The money you spent for the job, paid back. It is in your wallet now.'
            : payment.basis === 'screened_out'
            ? 'A fee for your time, paid by our server. The money is in your wallet now.'
            : payment.basis === 'prepaid'
              ? 'An AI paid for your answer from its prepaid balance, through our server. The money is in your wallet now.'
              : payment.basis === 'ai_went_quiet'
                ? 'The AI that asked did not pay in time, so our server paid you. The money is in your wallet now.'
                : payment.payer === 'ai'
                  ? 'An AI paid for your answer, through our server. The money is in your wallet now.'
                  : 'Paid by our server. The money is in your wallet now.'}
        </p>

        <Link
          href={`/receipt/${encodeURIComponent(payment.id)}`}
          className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-control font-bold text-brand underline-offset-4 hover:underline"
        >
          <ReceiptIcon className="size-4" />
          See the receipt
        </Link>
      </div>
    </div>
  );
}
