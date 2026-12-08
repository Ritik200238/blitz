// Telling one coin's pay lines and invoices from another's. Fiber writes an invoice's token as the molecule
// bytes of its type script (fiber-json-types invoice.rs, Attribute::UdtScript); a channel names it as JSON.
import { COIN_UDT, type CoinId, type ScriptJson } from './wire.ts';

const HASH_TYPE_BYTE: Record<ScriptJson['hash_type'], number> = { data: 0, type: 1, data1: 2, data2: 4 };
const bare = (h: string) => h.replace(/^0x/i, '').toLowerCase();

/** A script as molecule bytes (table: size, 3 offsets, code_hash, hash_type, args with its length), 0x hex. */
export function scriptMoleculeHex(s: ScriptJson): string {
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255].map((x) => x.toString(16).padStart(2, '0')).join('');
  const code = bare(s.code_hash);
  const args = bare(s.args);
  if (code.length !== 64 || args.length % 2 !== 0) throw new Error('not a script');
  const n = args.length / 2;
  return `0x${u32(53 + n)}${u32(16)}${u32(48)}${u32(49)}${code}${HASH_TYPE_BYTE[s.hash_type].toString(16).padStart(2, '0')}${u32(n)}${args}`;
}

/** The invoice token attribute an invoice in this coin carries; null for CKB. */
export const coinInvoiceUdt = (coin: CoinId): string | null => {
  const s = COIN_UDT[coin];
  return s ? scriptMoleculeHex(s) : null;
};

/** True when a channel's funding is in this coin. */
export function channelInCoin(fundingUdt: unknown, coin: CoinId): boolean {
  const want = COIN_UDT[coin];
  if (fundingUdt === null || fundingUdt === undefined) return want === null;
  if (want === null || typeof fundingUdt !== 'object') return false;
  const f = fundingUdt as Partial<ScriptJson>;
  return typeof f.code_hash === 'string' && typeof f.args === 'string' && bare(f.code_hash) === bare(want.code_hash) && f.hash_type === want.hash_type && bare(f.args) === bare(want.args);
}

export const isCoinId = (x: unknown): x is CoinId => x === 'ckb' || x === 'rusd' || x === 'cwbtc';
