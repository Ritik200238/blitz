'use client';
// Numbers from our own records, or nothing: payments to real people and how long they took. Never invented.

import { useEffect, useState } from 'react';
import type { ReceiptsRes } from '@/lib/contract';
import { seconds } from '@/lib/format';

export function LiveNumbers() {
  const [totals, setTotals] = useState<ReceiptsRes['totals'] | null>(null);
  useEffect(() => {
    let on = true;
    fetch('/api/receipts?people=1', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<ReceiptsRes>) : null))
      .then((r) => on && r && setTotals(r.totals), () => undefined);
    return () => {
      on = false;
    };
  }, []);
  // The line keeps its height while loading, so nothing below it jumps.
  return (
    <p className="min-h-6 text-sm text-ink-2">
      {totals && totals.paid > 0 && totals.medianPayMs !== null && (
        <>
          <b className="tabular-nums text-ink">{totals.paid.toLocaleString('en-US')}</b> payments to people so far, middle time{' '}
          <b className="tabular-nums text-ink">{seconds(totals.medianPayMs)}</b>.{' '}
          <a href="/receipts" className="font-semibold underline underline-offset-2">
            See the receipts
          </a>
        </>
      )}
    </p>
  );
}
