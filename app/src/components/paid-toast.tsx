'use client';
// Money that arrives while the person is looking at something else still gets said out loud:
// pay that was waiting for the pay line, or a task that was waiting for other workers to agree.
// A payment the current screen is already celebrating (it "claims" it) is skipped here.

import { SCREEN_COIN, usdPerCoin } from '@/lib/format';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useSession } from '@/lib/session';
import type { PaymentView } from '@/lib/contract';
import { seconds } from '@/lib/format';
import { CheckIcon } from './ui/icons';
import { Money } from './ui/money';

const SHOW_MS = 7_000;

export function PaidToast() {
  const { lastPaid, isClaimed, worker, config } = useSession();
  const [shown, setShown] = useState<{ seq: number; payments: PaymentView[] } | null>(null);
  const rate = worker?.earnings.usdPerCoin ?? usdPerCoin(SCREEN_COIN, config);

  useEffect(() => {
    if (!lastPaid) return;
    const mine = lastPaid.payments.filter((p) => !isClaimed(p));
    if (mine.length === 0) return;
    setShown({ seq: lastPaid.seq, payments: mine });
  }, [lastPaid, isClaimed]);

  // Its own timer, tied to what is on screen, so a later signal that shows nothing cannot strand a toast.
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const total = shown?.payments.reduce((sum, p) => sum + p.amount, 0) ?? 0;
  const single = shown?.payments.length === 1 ? shown.payments[0] : null;

  return (
    // The live region stays mounted so screen readers hear each new payment.
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex justify-center sm:inset-x-auto sm:right-6 sm:justify-end" role="status" aria-live="polite">
      {shown && (
        <div
          key={shown.seq}
          className="anim-toast pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-card border border-money/30 bg-card p-4 shadow-lg shadow-ink/10"
        >
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-money text-on-money">
            <CheckIcon className="size-4" />
          </span>
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold">
              {single ? 'Paid: ' : `${shown.payments.length} payments arrived: `}
              <Money units={total} rate={rate} plus className="text-money" usdClassName="text-ink-3" />
            </p>
            <p className="mt-0.5 text-ink-2">
              {single
                ? single.payMs !== null
                  ? `Paid in ${seconds(single.payMs)}. It is in your wallet now.`
                  : 'It is in your wallet now.'
                : 'Pay that was waiting has landed in your wallet.'}
            </p>
            <Link
              href={single ? `/receipt/${encodeURIComponent(single.id)}` : '/earnings'}
              className="mt-1 inline-block rounded-sm font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-ink"
            >
              {single ? 'See the receipt' : 'See all receipts'}
            </Link>
          </div>
          <button
            type="button"
            onClick={() => setShown(null)}
            className="-m-2 grid size-10 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-sunk hover:text-ink"
            aria-label="Dismiss"
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
