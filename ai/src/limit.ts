// The AI's spending limit.
//
// It is the PolicyEngine from @fiber-pay/sdk 0.3.3 (tested in spike/ai-test/t1_policy.mjs and
// t3_ask_human.mjs): checkPayment() before each payment, recordPayment() after it.
//
// Be clear about what this is: the limit lives in this program, NOT in the Fiber node. Anything
// that talks to the node's RPC directly skips it, and it starts from zero when the program restarts.
// The hard cap is the money in the AI's pay line: put in only what the AI may lose.
//
// Two things this file adds on top of the toolkit:
//  - a lock, so "check, pay, record" for one payment cannot interleave with another ask's payment
//    (two asks at once could otherwise both pass the check and together break the limit);
//  - fees count toward the window, because they leave the wallet too.
import { PolicyEngine } from '@fiber-pay/sdk';
import { toHexQuantity } from './hex.ts';

export interface LimitConfig {
  /** The most one payment may be (the price paid to one worker), in shannons. */
  maxPerPayment: number;
  /** The most that may leave the wallet in one window, fees included, in shannons. */
  maxPerWindow: number;
  /** Window length in seconds. Default: one hour. */
  windowSeconds?: number;
  /** The most payments in one window. Default: 1000. */
  maxPayments?: number;
}

export type LimitRefusal = 'limit_per_payment' | 'limit_per_window' | 'limit_rate';

export interface LimitStatus {
  maxPerPayment: number;
  maxPerWindow: number;
  windowSeconds: number;
  /** Spent in the current window (shannons, fees included). */
  used: number;
  /** Still allowed in the current window. */
  left: number;
}

export class SpendingLimit {
  private readonly engine: PolicyEngine;
  private readonly config: Required<LimitConfig>;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(config: LimitConfig) {
    for (const [name, v] of [['maxPerPayment', config.maxPerPayment], ['maxPerWindow', config.maxPerWindow]] as const) {
      if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${name} must be a whole number of shannons, 0 or more`);
    }
    this.config = { windowSeconds: 3600, maxPayments: 1000, ...config };
    this.engine = new PolicyEngine({
      name: 'blitz-ask-human',
      version: '1',
      enabled: true,
      spending: {
        maxPerTransaction: toHexQuantity(this.config.maxPerPayment),
        maxPerWindow: toHexQuantity(this.config.maxPerWindow),
        windowSeconds: this.config.windowSeconds,
      },
      rateLimit: { maxTransactions: this.config.maxPayments, windowSeconds: this.config.windowSeconds, cooldownSeconds: 0 },
      recipients: { allowUnknown: true },
      // This program only pays invoices. It never opens or closes pay lines.
      channels: { allowOpen: false, allowClose: false, allowForceClose: false },
      auditLogging: true,
    });
  }

  /**
   * May these payments be made right now? `amounts` are the prices (one per worker); `maxFeeEach` is
   * the most each may cost in fees. All of them together must fit in what is left of the window.
   * Returns null when allowed, or why not.
   */
  check(amounts: number[], maxFeeEach: number): LimitRefusal | null {
    let total = 0;
    for (const amount of amounts) {
      const verdict = this.engine.checkPayment({ amount: toHexQuantity(amount) });
      if (!verdict.allowed) {
        const types = verdict.violations.map((v) => v.type);
        if (types.includes('SPENDING_LIMIT_PER_TX')) return 'limit_per_payment';
        if (types.includes('SPENDING_LIMIT_PER_WINDOW')) return 'limit_per_window';
        return 'limit_rate';
      }
      total += amount + maxFeeEach;
    }
    // The toolkit checks one payment at a time; the sum (with worst-case fees) is checked here.
    if (BigInt(total) > this.engine.getRemainingAllowance().perWindow) return 'limit_per_window';
    return null;
  }

  /** Counts money that left the wallet (price + fee). Call it after every payment that may have gone out. */
  record(spent: number): void {
    this.engine.recordPayment(toHexQuantity(spent));
    this.engine.addAuditEntry('PAYMENT_SENT', true, { spent });
  }

  status(): LimitStatus {
    const left = this.engine.getRemainingAllowance().perWindow;
    const leftNumber = Number(left);
    return {
      maxPerPayment: this.config.maxPerPayment,
      maxPerWindow: this.config.maxPerWindow,
      windowSeconds: this.config.windowSeconds,
      used: Math.max(0, this.config.maxPerWindow - leftNumber),
      left: leftNumber,
    };
  }

  /** Runs `fn` alone: no other payment can be checked or made until it finishes. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
