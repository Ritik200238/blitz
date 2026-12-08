'use client';
// After a restore the old pay line's data is gone with the old browser. We used to offer to close that line from our
// side. Do not bring that button back until the money can be sent on: a close from our side ends with the worker's
// share in our safety watcher's wallet (see engine/src/flows/recover.ts). The old browser can still cash out.

import { useEffect, useState } from 'react';
import { Notice } from '@/components/ui/notice';
import { useSession } from '@/lib/session';
import { RESTORED_KEY } from '@/wallet/backup';

/** The wallet needs a moment after connecting before "no pay line" means anything. */
const SETTLE_MS = 25_000;

export function RecoverLine() {
  const { worker, walletState } = useSession();
  const [restored, setRestored] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    try {
      setRestored(window.localStorage.getItem(RESTORED_KEY));
    } catch {
      setRestored(null);
    }
  }, []);

  const lost =
    worker !== null &&
    restored === worker.pubkey &&
    worker.payLineState === 'ready' &&
    walletState.hubConnected &&
    walletState.payLine.state === 'none';
  useEffect(() => {
    setSettled(false);
    if (!lost) return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [lost]);

  if (!lost || !settled) return null;

  return (
    <Notice tone="wait" className="mb-6" title="Your old pay line stayed in the other browser">
      <p>
        The money on it can only be cashed out from there. If you still have that browser, close this page, open Blitz
        in that browser and choose Cash out: the money then goes to your own wallet address.
      </p>
      <p>If that browser is gone, we cannot return the money on that line yet.</p>
    </Notice>
  );
}
