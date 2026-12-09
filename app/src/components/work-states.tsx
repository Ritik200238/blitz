'use client';
// The states where a worker cannot do paid tasks. Each one gets its own plain explanation:
// what happened, why, what it means for their money, and what they can do.

import { HIDDEN_CHECK_MIN_PERCENT, HIDDEN_CHECK_MIN_SEEN, FORCED_CLOSE_MESSAGE, FORCED_CLOSE_RETURNED_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE, type WorkerView } from '@/lib/contract';
import { ButtonLink } from './ui/button';
import { Money } from './ui/money';
import { Notice } from './ui/notice';

function QueuedLine({ worker }: { worker: WorkerView }) {
  if (worker.queuedPayments === 0) return null;
  return (
    <p>
      {worker.queuedPayments} passed {worker.queuedPayments === 1 ? 'task is' : 'tasks are'} recorded for you (
      <Money units={worker.queuedAmount} rate={worker.earnings.usdPerCoin} />
      ), but cannot be paid out without a pay line.
    </p>
  );
}

/** We will not send starting coins, so no pay line can open. Tasks stay closed: unpaid work would be unfair. */
export function CoinsDenied({ worker }: { worker: WorkerView }) {
  const device = worker.coinsDeniedReason === 'device';
  return (
    <Notice
      tone="wait"
      title={device ? 'This browser already received starting coins' : "Today's limit for new workers is reached"}
    >
      {device ? (
        <p>
          Every new wallet needs starting coins from us to open a pay line, and we give them once per browser.
          This browser already got them for another wallet, so we cannot open a pay line for this one.
        </p>
      ) : (
        <p>
          Every new wallet needs starting coins from us to open a pay line, and we only have enough test
          money to set up a limited number of new workers each day. Today&apos;s are used up. Please try again
          tomorrow: your passed test is saved with this wallet.
        </p>
      )}
      <p>Tasks stay closed here, because without a pay line we could not pay you for them.</p>
      <QueuedLine worker={worker} />
    </Notice>
  );
}

/** Stopped by the hidden-check rule. Say the rule, the numbers, and what happens to money already earned. */
export function Blocked({ worker }: { worker: WorkerView }) {
  const { trust } = worker;
  return (
    <Notice
      tone="bad"
      title="Tasks are closed for this wallet"
      live="polite"
      actions={
        <ButtonLink href="/earnings" variant="secondary" size="md">
          See your earnings
        </ButtonLink>
      }
    >
      <p>{worker.blockedReason ?? 'Too many hidden checks were answered wrong.'}</p>
      <p>
        The rule: some tasks are hidden checks with a known answer. After {HIDDEN_CHECK_MIN_SEEN} of them, a wallet
        must have at least {HIDDEN_CHECK_MIN_PERCENT}% right.
        {trust.seen > 0 && (
          <>
            {' '}
            Yours: {trust.correct} of {trust.seen} right
            {trust.percent !== null && ` (${Math.round(trust.percent)}%)`}.
          </>
        )}
      </p>
      <p>Everything you were already paid stays yours, and you can still cash it out.</p>
    </Notice>
  );
}

/**
 * No pay line, so no paid work for now. It can close for more than one reason (a cash out, a wallet restore, the other
 * side), and our server opens a new one afterwards: so say neither "you cashed out" nor "closed for good".
 */
export function PayLineClosed({ worker }: { worker: WorkerView }) {
  const closing = worker.payLineState === 'closing';
  const waiting = worker.payLineError === FORCED_CLOSE_MESSAGE || worker.payLineError === FORCED_CLOSE_STUCK_MESSAGE;
  const forced = waiting || worker.payLineError === FORCED_CLOSE_RETURNED_MESSAGE;
  return (
    <Notice
      tone={waiting ? 'wait' : 'info'}
      title={closing ? 'Your pay line is closing' : forced ? 'Your pay line was closed by force' : 'Your pay line is closed'}
      actions={
        <ButtonLink href="/earnings" variant="secondary" size="md">
          See your earnings
        </ButtonLink>
      }
    >
      {/* After a forced close the usual words do not fit: the message from our server says what happens. */}
      {!forced && (
        <>
          <p>{closing ? 'The money on it is on its way to your own wallet address.' : 'The money that was on it went to your own wallet address.'}</p>
          <p>
            Tasks wait until there is a pay line to pay you through. A new one opens by itself while this page is open
            (after three closes in one day, the next day).
          </p>
        </>
      )}
      {worker.payLineError && <p>{worker.payLineError}</p>}
      <QueuedLine worker={worker} />
    </Notice>
  );
}
