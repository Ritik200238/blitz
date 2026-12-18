// Background loop of the engine (the "money" part). See docs/ARCHITECTURE.md.
//
// Three lanes. Each lane runs its step, waits, and runs it again: the next run is only scheduled
// when the last one has finished, so a step can never overlap itself. The lanes are separate so
// that a slow chain node (coins) cannot hold up opening pay lines or finishing payments.
// A step that throws is logged and simply runs again on the next turn.
import { repeatStep } from './flows/repeat.ts';
import { alertStep, telegramStep } from './flows/alerts.ts';
import { workStep } from './flows/work.ts';
import { jobStep } from './flows/job-life.ts';
import { verifyHubPeers } from './fiber/peers.ts';
import { coinsStep, payLineStep } from './flows/onboarding.ts';
import { paymentsStep } from './flows/payout.ts';
import { reconcileStep } from './flows/reconcile.ts';
import { expireOverdueAsks } from './flows/ask.ts';
import { topupStep } from './flows/prepaid.ts';
import { refundStep } from './flows/refund.ts';
import { feeStep } from './flows/fee.ts';
import { deliverStep } from './flows/events-feed.ts';
import { deleteOldPhotos } from './accounts/photos.ts';
import { deleteOldImages } from './flows/images.ts';
import { deleteOldMedia } from './flows/media.ts';

export interface LaneDef {
  name: string;
  /** Pause between the end of one run and the start of the next. */
  everyMs: number;
  step: () => Promise<void>;
  /** true: this lane starts only after `before` has finished (it needs the hub to be checked first). */
  afterBefore?: boolean;
}

interface Lane extends LaneDef {
  timer: ReturnType<typeof setTimeout> | null;
  /** Last error text and when it was printed: a node that is down would otherwise fill the log. */
  lastError: string;
  lastErrorAt: number;
}

export interface Ticker {
  start(): void;
  stop(): void;
  /** Run every step once, in order, right now. A failing step does not stop the next one. */
  tickOnce(): Promise<void>;
}

const REPEAT_ERROR_EVERY_MS = 30_000;

/**
 * @param defs   the lanes
 * @param before runs once after start(); lanes marked `afterBefore` wait for it. It is given a function
 *               that turns false when the ticker was stopped, so a retry loop inside it can end.
 */
export function createTicker(defs: LaneDef[], before?: (stillRunning: () => boolean) => Promise<void>): Ticker {
  const lanes: Lane[] = defs.map((d) => ({ ...d, timer: null, lastError: '', lastErrorAt: 0 }));
  let running = false;
  /** Bumped on every start and stop, so a step that finishes after a stop does not re-arm itself. */
  let generation = 0;

  async function runOnce(l: Lane): Promise<void> {
    try {
      await l.step();
      l.lastError = '';
    } catch (e) {
      const text = (e as Error)?.message ?? String(e);
      const at = Date.now();
      if (text !== l.lastError || at - l.lastErrorAt > REPEAT_ERROR_EVERY_MS) {
        console.error(`[ticker] ${l.name} step failed: ${text}`);
        l.lastError = text;
        l.lastErrorAt = at;
      }
    }
  }

  function arm(l: Lane, mine: number, delayMs: number): void {
    l.timer = setTimeout(async () => {
      await runOnce(l);
      // Re-armed only here, after the run is over: this is what makes overlap impossible.
      if (running && mine === generation) arm(l, mine, l.everyMs);
    }, delayMs);
    // The HTTP server keeps the engine alive; the ticker alone must not keep a finished test or script from exiting.
    l.timer.unref?.();
  }

  return {
    start() {
      if (running) return;
      running = true;
      const mine = ++generation;
      const live = () => running && mine === generation;
      for (const l of lanes) if (!before || !l.afterBefore) arm(l, mine, 0);
      if (before) {
        void before(live)
          .catch((e) => console.error(`[ticker] start check failed: ${(e as Error)?.message ?? e}`))
          .then(() => {
            if (!live()) return;
            for (const l of lanes) if (l.afterBefore) arm(l, mine, 0);
          });
      }
    },
    stop() {
      running = false;
      generation++;
      for (const l of lanes) {
        if (l.timer) clearTimeout(l.timer);
        l.timer = null;
      }
    },
    async tickOnce() {
      for (const l of lanes) await runOnce(l);
    },
  };
}

/** Known problem: nodes must be reconnected after a restart before they can pay. Done once, before the hub lanes start. */
async function checkHubFirst(stillRunning: () => boolean): Promise<void> {
  for (let attempt = 1; stillRunning(); attempt++) {
    try {
      const r = await verifyHubPeers();
      console.log(`[ticker] hub ${r.hubPubkey.slice(0, 10)}: ${r.channels} pay lines, ${r.connected} connected, ${r.reconnected.length} reconnected, ${r.offline.length} offline`);
      return;
    } catch (e) {
      if (attempt === 1 || attempt % 6 === 0) console.error(`[ticker] hub not reachable yet: ${(e as Error).message}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 5_000);
        t.unref?.();
      });
    }
  }
}

const engineTicker = createTicker(
  [
    // Starting coins: decide, send, confirm. Needs only the chain, so it does not wait for the hub.
    { name: 'coins', everyMs: 2_000, step: coinsStep },
    // Open one pay line at a time and watch it become ready.
    { name: 'payline', everyMs: 2_000, step: payLineStep, afterBefore: true },
    // Finish payments nobody is watching, recycle invoices that ran out.
    { name: 'payments', everyMs: 1_000, step: paymentsStep, afterBefore: true },
    // Close AI questions whose time is up. Without this a quiet AI's question closes only when someone else
    // happens to call the ask routes, and the person it owes waits (PRD feature 15).
    { name: 'asks', everyMs: 5_000, step: async () => void expireOverdueAsks() },
    // Compare our books with each pay line's balance at the hub (flows/reconcile.ts).
    { name: 'reconcile', everyMs: 30_000, step: reconcileStep, afterBefore: true },
    // Credit prepaid AI keys whose top-up invoice the hub was paid (flows/prepaid.ts).
    { name: 'topups', everyMs: 3_000, step: topupStep, afterBefore: true },
    // Send money our safety watcher collected from a force-closed pay line back to the person (flows/refund.ts).
    { name: 'refunds', everyMs: 60_000, step: refundStep, afterBefore: true },
    // Keep our fee on every person's public pay line (flows/fee.ts). Private ones, which is every pay line today,
    // keep the fee they were opened with: Fiber cannot change it, so they are not tried.
    { name: 'fee', everyMs: 30_000, step: async () => void (await feeStep()), afterBefore: true },
    // Turn question changes into events for AI keys, and send those due to webhooks (flows/events-feed.ts).
    { name: 'webhooks', everyMs: 2_000, step: async () => void (await deliverStep()) },
    // Tell people who are away that a task waits for them, and read what they send the bot (flows/alerts.ts).
    { name: 'alerts', everyMs: 3_000, step: alertStep },
    { name: 'telegram', everyMs: 1_000, step: telegramStep },
    // Written work: approve what nobody reviewed in a day, close rewrites nobody sent, end finished tasks (flows/work.ts).
    { name: 'work', everyMs: 60_000, step: async () => void workStep() },
    { name: 'jobs', everyMs: 30_000, step: async () => void jobStep() },
    // Post the next run of every repeating job that is due (flows/repeat.ts).
    { name: 'repeats', everyMs: 60_000, step: async () => void (await repeatStep()) },
    // Delete photos we no longer need to keep (accounts/photos.ts). Needs no node.
    { name: 'photos', everyMs: 10 * 60_000, step: async () => void (deleteOldPhotos(), deleteOldImages(), deleteOldMedia()) },
  ],
  checkHubFirst,
);

export function startTicker(): void {
  engineTicker.start();
}

export function stopTicker(): void {
  engineTicker.stop();
}

/** Tests and scripts: run every step once, in order, right now. */
export function tickOnce(): Promise<void> {
  return engineTicker.tickOnce();
}
