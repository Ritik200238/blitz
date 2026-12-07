// One line for every call into the wallet's node.
//
// Why: the node handles one command at a time (fiber-docs build/sdk/wasm-node.mdx, "API Model": calls are
// serialized through a mutex, firing many at once does not help). So we line them up here, where we can also
// let a worker's action (making an invoice) go ahead of background checks, and give every call a time limit.

export type Priority = 'user' | 'background';

/** After a call times out, how long the line waits for it to really end before moving on. */
const STUCK_CALL_CAP_MS = 30_000;

interface Job {
  label: string;
  priority: Priority;
  timeoutMs: number;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export interface QueueStats {
  /** Calls finished (ok or failed). */
  done: number;
  failed: number;
  timedOut: number;
  /** The most calls this queue ever had running at once. Must stay 1. */
  maxRunning: number;
  /** Longest line seen. */
  maxWaiting: number;
}

export class CallQueue {
  private waiting: Job[] = [];
  private running = 0;
  private closed = false;
  private idleWaiters: Array<() => void> = [];
  readonly stats: QueueStats = { done: 0, failed: 0, timedOut: 0, maxRunning: 0, maxWaiting: 0 };

  /** Adds a call to the line. Rejects if the call fails, takes longer than timeoutMs, or the queue is closed. */
  add<T>(label: string, run: () => Promise<T>, opts: { priority?: Priority; timeoutMs?: number } = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`wallet is stopped (${label})`));
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        label,
        priority: opts.priority ?? 'background',
        timeoutMs: opts.timeoutMs ?? 30_000,
        run,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (job.priority === 'user') {
        // After the other user calls, before every background call.
        const firstBackground = this.waiting.findIndex((j) => j.priority === 'background');
        if (firstBackground === -1) this.waiting.push(job);
        else this.waiting.splice(firstBackground, 0, job);
      } else {
        this.waiting.push(job);
      }
      this.stats.maxWaiting = Math.max(this.stats.maxWaiting, this.waiting.length);
      void this.pump();
    });
  }

  /** Number of calls waiting or running. */
  get size(): number {
    return this.waiting.length + this.running;
  }

  /** Stop taking calls. Calls still waiting are rejected; the one running is left to finish. */
  close(): void {
    this.closed = true;
    const dropped = this.waiting;
    this.waiting = [];
    for (const job of dropped) job.reject(new Error(`wallet is stopped (${job.label})`));
  }

  /** Resolves when nothing is running (or after maxMs, whichever comes first). */
  whenIdle(maxMs: number): Promise<void> {
    if (this.running === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, maxMs);
      this.idleWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async pump(): Promise<void> {
    if (this.running > 0) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.running += 1;
    this.stats.maxRunning = Math.max(this.stats.maxRunning, this.running);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let call: Promise<unknown> | undefined;
    try {
      call = job.run();
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          this.stats.timedOut += 1;
          reject(new Error(`wallet call took too long (${job.label})`));
        }, job.timeoutMs);
      });
      job.resolve(await Promise.race([call, limit]));
    } catch (error) {
      this.stats.failed += 1;
      // The caller hears about it right away...
      job.reject(error);
      // ...but after a time-out the real call may still be going. Give it a while to end before the next
      // call starts, so the node keeps seeing one call at a time. (If it never ends, move on after the cap;
      // the node's own lock still keeps calls apart.)
      if (timedOut && call) {
        const settled = call.then(
          () => undefined,
          () => undefined,
        );
        await Promise.race([settled, new Promise<void>((r) => setTimeout(r, STUCK_CALL_CAP_MS))]);
      }
    } finally {
      if (timer) clearTimeout(timer);
      this.stats.done += 1;
      this.running -= 1;
      if (this.running === 0) {
        const waiters = this.idleWaiters;
        this.idleWaiters = [];
        for (const wake of waiters) wake();
      }
      void this.pump();
    }
  }
}
