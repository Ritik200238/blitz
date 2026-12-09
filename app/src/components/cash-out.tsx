'use client';
// Cash out: close the pay line and send everything on it to the worker's own wallet address.
// Closing a pay line moves money on the chain and takes minutes, so the screen says so before the button is pressed, shows
// what will move and where, and says clearly if it fails.
//
// With the real browser wallet the close takes about 70 to 110 seconds, and the wallet marks the pay line
// "closing" for all of that time. So "closing" is always shown as a wait with a clock, never as a
// finished state: only "closed" (or the wallet handing back the transfer) counts as done.

import { useState } from 'react';
import { useWallet } from '@/wallet/react';
import { OnChainBalance } from './on-chain-balance';
import { useSession } from '@/lib/session';
import { FORCED_CLOSE_MESSAGE, FORCED_CLOSE_RETURNED_MESSAGE, FORCED_CLOSE_STUCK_MESSAGE } from '@/lib/contract';
import { shortId } from '@/lib/format';
import { Button } from './ui/button';
import { ExternalIcon } from './ui/icons';
import { Money } from './ui/money';
import { Notice } from './ui/notice';
import { BusyBar, TimedBar, useElapsed, waitNote } from './ui/progress';

// Measured with the real browser wallet: closing the pay line takes 70 to 110 seconds.
const CASH_OUT_USUAL_S = 70;

type Step =
  | { name: 'idle' }
  | { name: 'confirm' }
  | { name: 'working'; since: number }
  | { name: 'done'; txHash: string | null }
  | { name: 'failed'; message: string | null };

/**
 * Only the wallet's own plain-words errors may reach the screen. Anything else (a timeout, a raw
 * reply from inside the wallet) is written for developers and uses words workers never see.
 */
function plainReason(e: unknown): string | null {
  return e instanceof Error && e.name === 'WalletError' && e.message ? e.message : null;
}

export function CashOut() {
  const { wallet, state } = useWallet();
  const { worker, refresh } = useSession();
  const [step, setStep] = useState<Step>({ name: 'idle' });
  if (!worker) return null;

  const rate = worker.earnings.usdPerCoin;
  const line = state.payLine;
  const address = state.info?.address ?? worker.address;

  const run = async () => {
    setStep({ name: 'working', since: Date.now() });
    try {
      const { txHash } = await wallet.cashOut();
      setStep({ name: 'done', txHash });
      void refresh();
    } catch (e) {
      setStep({ name: 'failed', message: plainReason(e) });
    }
  };

  // A line closed the slow way: nothing has reached the address yet, whatever the wallet's own view says.
  if (worker.payLineError === FORCED_CLOSE_MESSAGE) return <ClosedByForce address={address} stage="waiting" />;
  if (worker.payLineError === FORCED_CLOSE_STUCK_MESSAGE) return <ClosedByForce address={address} stage="stuck" />;
  if (worker.payLineError === FORCED_CLOSE_RETURNED_MESSAGE) return <ClosedByForce address={address} stage="returned" />;

  if (line.state === 'closed' || step.name === 'done') {
    return <Finished closed={line.state === 'closed'} txHash={step.name === 'done' ? step.txHash : null} address={address} />;
  }

  // "closing" without a step means the page was reloaded part-way: still a wait, but we no longer
  // know when it began, so no clock.
  if (step.name === 'working' || line.state === 'closing') {
    return <Working since={step.name === 'working' ? step.since : null} />;
  }

  if (line.state !== 'ready') {
    return (
      <Notice title="Cash out opens when your pay line is ready">
        <p>
          {worker.coinsState === 'denied'
            ? 'This wallet has no pay line, so there is nothing on it to cash out.'
            : 'Your pay line is still being set up. Once it is ready, you can send what is on it to your own wallet address at any time.'}
        </p>
      </Notice>
    );
  }

  return (
    <div className="rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-5">
      <h3 className="text-2xl font-extrabold">Cash out</h3>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        Closes your pay line and sends everything on it to your own wallet address. There is no minimum.
      </p>

      <dl className="mt-4 space-y-2 text-sm">
        <div className="flex flex-wrap justify-between gap-x-4">
          <dt className="text-ink-2">On your pay line now</dt>
          <dd className="font-semibold">
            <Money units={line.local} rate={rate} />
          </dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-4">
          <dt className="text-ink-2">Goes to your address</dt>
          <dd className="font-mono text-xs" title={address}>
            {shortId(address, 12, 8)}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-xs leading-5 text-ink-3">
        The pay line holds what you earned plus the starting coins your wallet put into it. All of it goes to you.
      </p>

      {step.name === 'failed' && (
        <Notice tone="bad" className="mt-4" title="Cash out did not go through">
          <p>Your pay line is still open and your money is still on it. You can keep working or try again.</p>
          {step.message && <p>What the wallet said: {step.message}</p>}
        </Notice>
      )}

      {step.name === 'confirm' ? (
        <div className="mt-4 rounded-control border border-wait/30 bg-wait-soft p-4">
          <p className="text-sm font-semibold">Before you do this</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-ink-2">
            <li>It takes about two minutes. Keep this page open until it says it is done.</li>
            <li>Your pay line closes. A new one opens by itself a couple of minutes later while this page is open, so you can keep earning.</li>
            <li>If it fails, your money stays on your pay line and we say so here.</li>
            <li>It is test money: the coins have no real value yet.</li>
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="md" onClick={run} disabled={!state.hubConnected}>
              Yes, cash out <Money units={line.local} rate={null} unit="short" />
            </Button>
            <Button size="md" variant="quiet" onClick={() => setStep({ name: 'idle' })}>
              Not now
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4">
          <Button variant="secondary" size="md" onClick={() => setStep({ name: 'confirm' })} disabled={!state.hubConnected}>
            {step.name === 'failed' ? 'Try cash out again' : 'Cash out'}
          </Button>
        </div>
      )}
      {!state.hubConnected && (
        <p className="mt-2 text-xs text-ink-3" role="status">
          Your wallet is reconnecting to our server. Cash out opens again once it is back.
        </p>
      )}
    </div>
  );
}

/** After a forced close our safety watcher collects the money (about 4 hours) and our server sends it back. */
function ClosedByForce({ address, stage }: { address: string; stage: 'waiting' | 'stuck' | 'returned' }) {
  return (
    <Notice tone={stage === 'returned' ? 'info' : 'wait'} title="Your pay line was closed by force">
      {stage === 'returned' ? (
        <p>Its money is back at your wallet address. A new pay line opens by itself while this page is open.</p>
      ) : stage === 'stuck' ? (
        <p>
          Our server could not send the money on that line back to your wallet address by itself. Nothing is lost: our
          team sees this and sends it by hand. This is a test network: no real money is involved.
        </p>
      ) : (
        <p>
          This happens when your wallet stops answering in the middle of a payment, for example when the page is shut.
          The money on that line is not lost: our safety watcher collects it in about 4 hours, and our server then sends
          it back to your wallet address by itself. A new pay line opens after that. This is a test network: no real
          money is involved.
        </p>
      )}
      <p>Your wallet address:</p>
      <p className="break-all font-mono text-xs">{address}</p>
    </Notice>
  );
}

/** The ~70 second wait. `since` is null when the page was reloaded while the pay line was closing. */
function Working({ since }: { since: number | null }) {
  return (
    <Notice tone="wait" title="Closing your pay line">
      <p>
        Your wallet and our server agree on the final amounts, then the transfer to your own address is recorded
        publicly. That recording is the slow part. Keep this page open.
      </p>
      {since === null ? (
        <>
          <BusyBar label="Closing your pay line" />
          <p className="text-xs">This takes about {CASH_OUT_USUAL_S} seconds from the moment it started.</p>
        </>
      ) : (
        <Clock since={since} />
      )}
    </Notice>
  );
}

function Clock({ since }: { since: number }) {
  const elapsed = useElapsed(since);
  return (
    <>
      <div className="flex items-center gap-3">
        <TimedBar since={since} usualSeconds={CASH_OUT_USUAL_S} label="Closing your pay line" tone="wait" />
        <span className="shrink-0 text-xs tabular-nums">{Math.floor(elapsed)} s</span>
      </div>
      <p className="text-xs">{waitNote(elapsed, CASH_OUT_USUAL_S)}</p>
    </>
  );
}

function Finished({ closed, txHash, address }: { closed: boolean; txHash: string | null; address: string }) {
  // The wallet gave up waiting (3 minutes) without seeing the transfer and the pay line has not
  // closed: say exactly that, and do not call it done.
  if (!closed && !txHash) {
    return (
      <Notice tone="wait" title="Cash out is taking much longer than usual">
        <p>
          Your pay line is still closing and your wallet has not seen the transfer to your address yet. Keep this
          page open: this box changes to &ldquo;Cashed out&rdquo; when the pay line has closed.
        </p>
        <p className="break-all font-mono text-xs">{address}</p>
      </Notice>
    );
  }

  return (
    <Notice tone="good" title={closed ? 'Cashed out' : 'Cash out sent'}>
      <p>
        {closed
          ? 'Your pay line is closed and the money that was on it was sent to your own wallet address.'
          : 'The transfer of everything on your pay line to your own wallet address has been sent. Your pay line is finishing closing.'}
      </p>
      <p className="break-all font-mono text-xs">{address}</p>
      {txHash && (
        <p>
          <a
            href={`https://testnet.explorer.nervos.org/transaction/${txHash}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
          >
            See the transfer on the public record
            <ExternalIcon className="size-4" />
          </a>{' '}
          <span className="font-mono text-xs">({shortId(txHash, 10, 6)})</span>
        </p>
      )}
      <OnChainBalance />
      <p>
        Want to keep earning? Leave this page open: a new pay line opens by itself a couple of minutes after this one
        has closed, and pay for any work you do meanwhile waits for it.
      </p>
    </Notice>
  );
}
