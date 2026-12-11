// The one coin this Blitz pays in (PAY_COIN), and how to tell a pay line or an amount in it apart from others.
// Every amount we store is in that coin's smallest unit (8 decimals for every coin we support, contract.ts).
// A pay line in another coin (left from before PAY_COIN changed) is never used to pay.
import { COINS, UNITS_PER_COIN, type CoinId, type CoinInfo, type ScriptJson } from './contract.ts';
import { config } from './config.ts';

export const PAY: CoinInfo = COINS[config.PAY_COIN];

/** CKB a pay line keeps back on our side that can never be paid out (measured 7 Dec 2026, contract.ts COINS.ckb). */
const CKB_LINE_RESERVE = 100;

/**
 * The most one worker's pay line can ever carry, in pay-coin units: no single payment can be bigger, so no price or
 * tip may be either (Fiber v0.10.1 cannot add money to an open channel).
 */
export const payLineMost = (): number =>
  Math.round((PAY.udt ? config.WORKER_CHANNEL_COINS : Math.max(0, config.WORKER_CHANNEL_CKB - CKB_LINE_RESERVE)) * UNITS_PER_COIN);

/** Dollars per whole pay coin: fixed for a dollar coin, the market figure in the settings for CKB, else null. */
export const PAY_USD: number | null = PAY.usdPerCoin ?? (PAY.id === 'ckb' ? config.USD_PER_CKB : null);

const norm = (s: ScriptJson) => `${s.code_hash.toLowerCase()}|${s.hash_type}|${s.args.toLowerCase()}`;

export function sameScript(a: ScriptJson | null | undefined, b: ScriptJson | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return norm(a) === norm(b);
}

/** Which of our coins a channel's funding is in; null for a token we do not know. */
export function coinOfUdt(udt: ScriptJson | null | undefined): CoinId | null {
  if (!udt) return 'ckb';
  for (const c of Object.values(COINS)) if (c.udt && sameScript(c.udt, udt)) return c.id;
  return null;
}

const HASH_TYPE_BYTE: Record<ScriptJson['hash_type'], number> = { data: 0, type: 1, data1: 2, data2: 4 };

/**
 * A script as molecule bytes, hex with 0x: how parse_invoice writes an invoice's udt_script attribute
 * (fiber-json-types invoice.rs). Table layout: total size, 3 offsets, code_hash (32), hash_type (1),
 * args (4-byte length + bytes), all little-endian.
 */
export function scriptMoleculeHex(s: ScriptJson): string {
  const hex = (b: string) => b.replace(/^0x/i, '').toLowerCase();
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255].map((x) => x.toString(16).padStart(2, '0')).join('');
  const code = hex(s.code_hash);
  const args = hex(s.args);
  if (code.length !== 64 || args.length % 2 !== 0) throw new Error('not a script');
  const argsLen = args.length / 2;
  const total = 16 + 32 + 1 + 4 + argsLen;
  return `0x${u32(total)}${u32(16)}${u32(48)}${u32(49)}${code}${HASH_TYPE_BYTE[s.hash_type].toString(16).padStart(2, '0')}${u32(argsLen)}${args}`;
}

/** True when a channel (or invoice) is in the pay coin. */
export const inPayCoin = (x: { funding_udt_type_script?: ScriptJson | null }): boolean => coinOfUdt(x.funding_udt_type_script ?? null) === PAY.id;
