'use client';
// The wallet's keys are saved in this browser. Unless the browser promises to keep them (navigator.storage.persist),
// a phone low on space may delete them, and any money still in the pay line with them. Say so once, plainly,
// and only once there is money to lose: before the first payment it would only cover the "You passed" moment.

import { useState } from 'react';
import { useWallet } from '@/wallet/react';
import { useSession } from '@/lib/session';
import { Notice } from './ui/notice';

const DISMISSED = 'blitz.storageNoticeSeen';

export function StorageNotice() {
  const { state } = useWallet();
  const { worker } = useSession();
  const [hidden, setHidden] = useState(() => typeof localStorage !== 'undefined' && localStorage.getItem(DISMISSED) === '1');
  const hasMoney = worker !== null && (worker.earnings.total > 0 || worker.queuedAmount > 0);
  // A restored wallet whose pay line stayed in the other browser: the "old pay line" box says what to do, and two
  // warnings on top of each other bury it.
  const lineElsewhere = worker !== null && worker.payLineState === 'ready' && state.payLine.state === 'none';
  if (hidden || !hasMoney || lineElsewhere || state.status !== 'running' || state.storageKept !== false) return null;
  const close = () => {
    try {
      localStorage.setItem(DISMISSED, '1');
    } catch {
      /* storage blocked: the notice just shows again next time */
    }
    setHidden(true);
  };
  return (
    <Notice tone="wait" className="mb-6" title="This browser may clear your wallet when space runs low">
      <p>
        Your wallet lives only in this browser. Save its backup file on the Earnings page, and cash out often. Adding Blitz to your home screen makes the browser more likely to keep it.
      </p>
      <button type="button" onClick={close} className="mt-2 min-h-11 text-sm font-medium underline underline-offset-2">
        Got it
      </button>
    </Notice>
  );
}
