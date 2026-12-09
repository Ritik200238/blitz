'use client';
// After a restore the old pay line's data is gone with the old browser. The fast way back is to cash out from that
// browser. If it is gone, our server can close the line from its side: that is a forced close, so the money comes
// back the slow way (our safety watcher collects it after about 4 hours, then engine/src/flows/refund.ts sends it
// to this wallet's address). Shown only to a restored wallet that really has no line.

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { api, failureMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { RESTORED_KEY } from '@/wallet/backup';

/** The wallet needs a moment after connecting before "no pay line" means anything (the server checks 20 s). */
const SETTLE_MS = 25_000;

export function RecoverLine() {
  const { worker, walletState, withSession, refresh } = useSession();
  const [restored, setRestored] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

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

  const recover = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await withSession(() => api.recoverPayLine());
      await refresh();
    } catch (e) {
      setProblem(failureMessage(e));
    }
    setBusy(false);
  };

  return (
    <Notice
      tone="wait"
      className="mb-6"
      title="Your old pay line stayed in the other browser"
      actions={
        <Button size="md" variant="secondary" busy={busy} onClick={() => void recover()}>
          That browser is gone: send the money here
        </Button>
      }
    >
      <p>
        Fastest: if you still have that browser, close this page, open Blitz in that browser and choose Cash out. The
        money then goes to your own wallet address in about a minute.
      </p>
      <p>
        If that browser is gone, we close the old line from our side. Its money then comes back to this wallet&apos;s
        address in about 4 to 5 hours, and a new pay line opens by itself.
      </p>
      {problem && <p className="mt-2 font-semibold text-bad">{problem}</p>}
    </Notice>
  );
}
