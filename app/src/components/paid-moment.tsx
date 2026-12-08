'use client';
// The one moment of delight in the product: the money arrives, with the measured time.
// The green bar crosses the slip in exactly the time the payment took (PaymentView.payMs),
// so "0.4 s" is not just a number, it is something the person just watched happen.

import Link from 'next/link';
import type { CSSProperties } from 'react';
import type { PaymentView } from '@/lib/contract';
import { amountParts, coinInfo, seconds } from '@/lib/format';
import { ReceiptIcon } from './ui/icons';

export function PaidMoment({ payment, rate }: { payment: PaymentView; rate: number | null }) {
  const big = amountParts(payment.amount, coinInfo(payment.coin), rate);
  const payMs = payment.payMs;
  const style = { '--pay-ms': `${Math.max(80, payMs ?? 300)}ms` } as CSSProperties;
  return (
    <div className="slip-wrap anim-pop" style={style}>
      <div className="slip px-6 pb-9 pt-6 sm:px-8">
        <div className="flex items-start justify-between gap-4">
          <p className="text-xs font-bold uppercase tracking-widest text-money">Paid</p>
          <svg viewBox="0 0 24 24" className="size-7 text-money" aria-hidden="true">
            <path
              className="tick-path"
              d="M5 12.5l4.5 4.5L19 7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <p className="mt-1 flex flex-wrap items-baseline gap-x-3" role="status">
          <span className="font-mono text-6xl font-semibold tracking-tight text-money tabular-nums sm:text-7xl">
            +{big.num}
          </span>
          <span className="text-lg font-semibold">{big.word}</span>
          {big.usdText !== null && (
            <span className="text-sm text-ink-3">
              ≈ <span className="font-mono tabular-nums">{big.usdText}</span>
            </span>
          )}
        </p>

        <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-money-soft" aria-hidden="true">
          <div className="sweep-fill h-full rounded-full bg-money" />
        </div>
        <p className="mt-3 font-display text-2xl font-bold tracking-tight">
          {payMs !== null ? (
            <>
              Paid in <span className="tabular-nums">{seconds(payMs)}</span>
            </>
          ) : (
            'Paid'
          )}
        </p>
        <p className="mt-1 text-sm text-ink-2">
          {payment.basis === 'screened_out'
            ? 'A fee for your time, paid by our server. The money is in your wallet now.'
            : payment.basis === 'prepaid'
              ? 'An AI paid for your answer from its prepaid balance, through our server. The money is in your wallet now.'
              : payment.basis === 'ai_went_quiet'
              ? 'The AI that asked did not pay in time, so our server paid you. The money is in your wallet now.'
              : payment.payer === 'ai'
                ? 'An AI paid for your answer, through our server. The money is in your wallet now.'
                : 'Paid by our server. The money is in your wallet now.'}
        </p>

        <div className="slip-rule mt-5 pt-4">
          <Link
            href={`/receipt/${encodeURIComponent(payment.id)}`}
            className="inline-flex items-center gap-1.5 rounded-control text-sm font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-ink"
          >
            <ReceiptIcon className="size-4" />
            See the receipt
          </Link>
        </div>
      </div>
    </div>
  );
}
