import { createHash, randomBytes } from 'node:crypto';
import { SHANNONS_PER_CKB } from './contract.ts';

export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256Hex = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

/** Number -> Fiber's hex quantity ("0x..."). */
export const toHex = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
export const fromHex = (h: string) => Number(BigInt(h));
export const ckbToShannons = (ckb: number) => Math.round(ckb * SHANNONS_PER_CKB);
export const shannonsToCkb = (s: number) => s / SHANNONS_PER_CKB;
/** Wallet ids are compared without 0x and in lower case. */
export const normPubkey = (p: string) => p.replace(/^0x/i, '').toLowerCase();
/** Native nodes say "ChannelReady", browser nodes say "CHANNEL_READY". */
export const isChannelReady = (stateName: string) => /^channel_?ready$/i.test(stateName);
export const parseJson = <T>(s: string | null | undefined): T | null => (s == null ? null : (JSON.parse(s) as T));
/** Payment hashes and secrets are compared in lower case with 0x in front. */
export const normHash = (h: string) => `0x${h.replace(/^0x/i, '').toLowerCase()}`;
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** An error's message, cut short enough for a log line or an event. */
export const errorText = (e: unknown, max = 300) => ((e as Error)?.message ?? String(e)).slice(0, max);

/**
 * Counts failures per key (for example per client address) over a sliding window, to slow down guessing.
 * Bounded: past `maxKeys` keys the expired ones are dropped, and if that is not enough the oldest go.
 */
export class FailureLimiter {
  private readonly seen = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  private recent(key: string, at: number): number[] {
    const kept = (this.seen.get(key) ?? []).filter((t) => t > at - this.windowMs);
    if (kept.length === 0) this.seen.delete(key);
    else this.seen.set(key, kept);
    return kept;
  }

  blocked(key: string, at = Date.now()): boolean {
    return this.recent(key, at).length >= this.max;
  }

  note(key: string, at = Date.now()): void {
    const times = [...this.recent(key, at), at];
    this.seen.delete(key); // re-inserted last, so the map stays ordered oldest first
    this.seen.set(key, times);
    if (this.seen.size <= this.maxKeys) return;
    for (const k of [...this.seen.keys()]) this.recent(k, at);
    for (const k of this.seen.keys()) {
      if (this.seen.size <= this.maxKeys) break;
      this.seen.delete(k);
    }
  }

  get size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }
}

/**
 * What a Fiber node takes to forward a payment: amount x rate / 1,000,000, rounded UP, exactly as fnn v0.10.1
 * computes it (crates/fiber-lib/src/fiber/fee.rs, calculate_tlc_forward_fee). `rateHex` is fnn's
 * tlc_fee_proportional_millionths as it reports it ("0x3e8"). null when it cannot be read. Used where a receipt
 * records the fee our hub took (flows/ask.ts) and to fill in receipts recorded before it did (db.ts).
 */
export function forwardFee(amount: number, rateHex: string): number | null {
  try {
    const rate = BigInt(rateHex);
    if (rate < 0n || !Number.isSafeInteger(amount) || amount < 0) return null;
    return Number((BigInt(amount) * rate + 999_999n) / 1_000_000n);
  } catch {
    return null;
  }
}
