'use client';
// What the worker's own address holds on the CKB chain, read from the chain through our server.
// Shown once the pay line is closing or closed: the wallet's own view of a pay line can lag after a forced
// close, the chain does not (BUILD-PLAN section 9).

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { FORCED_CLOSE_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE, type OnChainRes } from '@/lib/contract';
import { useSession } from '@/lib/session';
import { Money } from './ui/money';
import { ExternalIcon, Spinner } from './ui/icons';

const REFRESH_MS = 15_000;

export function OnChainBalance() {
  const [res, setRes] = useState<OnChainRes | null>(null);
  const [problem, setProblem] = useState(false);
  const { worker } = useSession();
  // Only an agreed close that has finished brings that CKB back; after a forced close it never arrives.
  const cameBack = worker?.payLineState === 'closed' && worker.payLineError !== FORCED_CLOSE_MESSAGE && worker.payLineError !== FORCED_CLOSE_STUCK_MESSAGE;

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const r = await api.onChain();
        if (alive) {
          setRes(r);
          setProblem(false);
        }
      } catch {
        if (alive) setProblem(true);
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (!res) {
    return (
      <p className="flex items-center gap-2 text-sm text-ink-2" role="status">
        {problem ? 'We could not read the chain just now; trying again.' : (<><Spinner /> Reading your address on the chain…</>)}
      </p>
    );
  }
  return (
    <div className="rounded-control border border-line p-3 text-sm">
      <p className="text-ink-2">Your own wallet address holds, on the chain right now</p>
      {res.coinUnits !== null && (
        <p className="mt-1 text-xl font-semibold">
          <Money units={res.coinUnits} rate={null} coin={res.coin} />
        </p>
      )}
      <p className={res.coinUnits !== null ? 'mt-1 text-sm text-ink-2' : 'mt-1 text-xl font-semibold'}>
        <Money units={res.shannons} rate={null} coin="ckb" />
        {res.coinUnits !== null && cameBack && ' (the CKB that held your pay line open, back to you)'}
      </p>
      <p className="mt-1 text-xs text-ink-3">
        Read from block {res.blockNumber.toLocaleString('en-US')}, refreshed every {REFRESH_MS / 1000} s.{' '}
        <a
          href={`https://testnet.explorer.nervos.org/address/${res.address}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-ink"
        >
          Check it on the public record
          <ExternalIcon className="size-3.5" />
        </a>
      </p>
    </div>
  );
}
