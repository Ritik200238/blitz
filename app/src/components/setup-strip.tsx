'use client';
// The wait between passing the test and the first payment is real (usually 1 to 4 minutes on testnet),
// so we show it for what it is: two named steps, why each takes time, and how much pay is waiting.
// Tasks are open during this wait; their pay is queued and lands when the pay line is ready.

import { useEffect, useState, type ReactNode } from 'react';
import { useSession } from '@/lib/session';
import type { WorkerView } from '@/lib/contract';
import { Button } from './ui/button';
import { CheckIcon } from './ui/icons';
import { Money } from './ui/money';
import { Notice } from './ui/notice';
import { TimedBar, useElapsed, waitNote } from './ui/progress';

// Measured on practice money before the build (PRD section 7): coins confirmed in 35 s,
// pay line ready in 47 to 52 s. These are typical times, not promises; the bar says so if it runs over.
const COINS_USUAL_S = 35;
const PAY_LINE_USUAL_S = 50;
// How long one pay line holds the lane before the next can start: the funding transaction reached a block after
// 17 to 46 s on 6 real lines (9 Dec), 32 s in the middle.
const LANE_USUAL_S = 35;

export type SetupStage = 'coins' | 'pay_line' | 'ready' | 'coins_failed' | 'pay_line_failed' | 'denied' | 'closed';

export function setupStage(worker: WorkerView): SetupStage {
  if (worker.coinsState === 'denied') return 'denied';
  if (worker.payLineState === 'ready') return 'ready';
  if (worker.payLineState === 'closing' || worker.payLineState === 'closed') return 'closed';
  if (worker.coinsState === 'failed') return 'coins_failed';
  if (worker.payLineState === 'failed') return 'pay_line_failed';
  if (worker.coinsState === 'confirmed') return 'pay_line';
  return 'coins';
}

/** When this browser first saw a stage begin. Kept across reloads so the bar does not start over. */
function useStageStart(workerId: string, stage: SetupStage): number {
  const [start, setStart] = useState(() => Date.now());
  useEffect(() => {
    const key = `blitz.setup.${workerId}.${stage}`;
    let at = Date.now();
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (Number.isFinite(saved) && saved > 0) at = saved;
      else window.localStorage.setItem(key, String(at));
    } catch {
      /* storage blocked: the bar simply starts now */
    }
    setStart(at);
  }, [workerId, stage]);
  return start;
}

export function SetupStrip() {
  const { worker, config, walletState } = useSession();
  if (!worker) return null;
  const stage = setupStage(worker);
  const rate = worker.earnings.usdPerCoin;

  const waiting =
    worker.queuedPayments > 0 ? (
      <p>
        <strong className="font-semibold text-ink">
          {worker.queuedPayments} paid {worker.queuedPayments === 1 ? 'task' : 'tasks'} waiting
        </strong>{' '}
        (<Money units={worker.queuedAmount} rate={rate} />
        ). {worker.queuedPayments === 1 ? 'It arrives' : 'They arrive'} the moment your pay line is ready.
      </p>
    ) : null;

  if (stage === 'ready' || stage === 'denied' || stage === 'closed') return null;

  if (stage === 'coins' && worker.checksBeforeCoins > 0) {
    return (
      <Notice tone="info" title="Keep going: your pay line opens after a few good answers">
        <p>
          Some tasks are checks with a known answer. Get {worker.checksBeforeCoins} more of them right and we set up your
          pay line. This keeps scripts from taking the starting coins.
        </p>
        {waiting}
      </Notice>
    );
  }

  if (stage === 'coins_failed' || stage === 'pay_line_failed') {
    return (
      <Notice
        tone="bad"
        title={stage === 'coins_failed' ? 'Your starting coins did not arrive' : 'Your pay line could not be opened'}
        actions={
          <Button variant="secondary" size="md" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        }
      >
        <p>
          This is a problem on our side, not something you did. Until it is fixed, tasks you pass cannot be paid
          out to this wallet.
        </p>
        {waiting ?? <p>No pay is waiting, so nothing of yours is stuck.</p>}
        {worker.payLineError && (
          <details className="text-xs">
            <summary className="cursor-pointer rounded-sm font-semibold">Detail for our team</summary>
            <p className="mt-1 break-words font-mono">{worker.payLineError}</p>
          </details>
        )}
      </Notice>
    );
  }

  return (
    <SetupProgress
      key={stage}
      workerId={worker.id}
      stage={stage}
      coinsSent={worker.coinsState === 'sent'}
      startCoins={config?.startCoinsCkb ?? null}
      connected={walletState.hubConnected}
      ahead={worker.payLineAhead}
      waiting={waiting}
    />
  );
}

interface SetupProgressProps {
  workerId: string;
  stage: 'coins' | 'pay_line';
  coinsSent: boolean;
  startCoins: number | null;
  connected: boolean;
  /** People whose pay line opens first (null: not waiting for a turn). */
  ahead: number | null;
  waiting: ReactNode;
}

function SetupProgress({ workerId, stage, coinsSent, startCoins, connected, ahead, waiting }: SetupProgressProps) {
  const since = useStageStart(workerId, stage);
  const elapsed = useElapsed(since);
  const usual = stage === 'coins' ? COINS_USUAL_S : PAY_LINE_USUAL_S;

  const title = stage === 'coins' ? 'Sending your starting coins' : 'Opening your pay line';
  const why =
    stage === 'coins'
      ? `We are sending ${startCoins ?? 'your'} test coins to your wallet, so it can open a pay line. ${
          coinsSent ? 'They are sent; we are waiting for the transfer to be confirmed.' : 'The transfer is recorded publicly, which is what takes the time.'
        }`
      : 'Your pay line is the direct line we pay you through. Opening it happens once. After that, each payment takes about a second.';

  return (
    <section
      aria-labelledby="setup-title"
      className="rounded-card border-2 border-ink shadow-[5px_5px_0_var(--ink)] bg-card p-4 sm:p-5"
    >
      <ol className="flex items-center gap-2 text-xs font-semibold text-ink-3" aria-label="Setting up your pay">
        <StepChip n={1} label="Starting coins" state={stage === 'coins' ? 'active' : 'done'} />
        <span className="h-px w-6 bg-line-strong" aria-hidden="true" />
        <StepChip n={2} label="Pay line" state={stage === 'pay_line' ? 'active' : 'todo'} />
        <span className="h-px w-6 bg-line-strong" aria-hidden="true" />
        <StepChip n={3} label="Paid in about a second" state="todo" />
      </ol>

      <h2 id="setup-title" className="mt-4 text-2xl font-extrabold">
        {title}
      </h2>
      <p className="mt-1 text-sm leading-6 text-ink-2">{why}</p>

      <div className="mt-3 flex items-center gap-3">
        <TimedBar since={since} usualSeconds={usual} label={title} />
        <span className="shrink-0 text-xs tabular-nums text-ink-3">{Math.floor(elapsed)} s</span>
      </div>
      <p className="mt-2 text-xs text-ink-3" role="status">
        {stage === 'pay_line' && !connected
          ? 'Your wallet is reconnecting to our server. The pay line opens once it is back.'
          : stage === 'pay_line' && ahead !== null && ahead > 0
            ? `${ahead} ${ahead === 1 ? 'person is' : 'people are'} ahead of you: pay lines open one at a time, about ${LANE_USUAL_S} seconds each. Your turn comes in about ${Math.max(1, Math.ceil(((ahead * LANE_USUAL_S) + PAY_LINE_USUAL_S) / 60))} ${Math.ceil(((ahead * LANE_USUAL_S) + PAY_LINE_USUAL_S) / 60) <= 1 ? 'minute' : 'minutes'}, and you can work meanwhile.`
            : waitNote(elapsed, usual)}
      </p>

      <div className="mt-4 border-t border-line pt-3 text-sm leading-6 text-ink-2">
        {waiting ?? (
          <p>
            <strong className="font-semibold text-ink">You can start tasks now.</strong> Pay for them waits here and
            arrives the moment your pay line is ready.
          </p>
        )}
      </div>
    </section>
  );
}

function StepChip({ n, label, state }: { n: number; label: string; state: 'done' | 'active' | 'todo' }) {
  return (
    <li
      className={`flex items-center gap-1.5 ${state === 'active' ? 'text-ink' : ''}`}
      aria-current={state === 'active' ? 'step' : undefined}
    >
      <span
        className={`grid size-5 place-items-center rounded-full text-[0.6875rem] ${
          state === 'done'
            ? 'bg-money text-on-money'
            : state === 'active'
              ? 'bg-brand text-on-brand'
              : 'border border-line-strong'
        }`}
        aria-hidden="true"
      >
        {state === 'done' ? <CheckIcon className="size-3" /> : n}
      </span>
      <span className={state === 'todo' ? 'max-sm:sr-only' : ''}>
        {label}
        {state === 'done' && <span className="sr-only"> (done)</span>}
      </span>
    </li>
  );
}
