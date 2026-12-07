// The worker's page sends both an address and its lock script. Starting coins go to that address,
// so we refuse anything that is not practice money (testnet) or where the two do not match:
// a mismatch means coins could go somewhere the wallet cannot spend from.
import { ccc } from '@ckb-ccc/core';

export interface LockScript {
  code_hash: string;
  hash_type: string;
  args: string;
}

const HASH32_RE = /^0x[0-9a-f]{64}$/;
const HEX_RE = /^0x([0-9a-f]{2})*$/;
const HASH_TYPES = new Set(['type', 'data', 'data1', 'data2']);

// Only used for its address prefix ("ckt") and its built-in table of well-known scripts.
// Making it opens no connection, and decoding an address never calls the network.
const testnet = new ccc.ClientPublicTestnet();

/** Lower-cases the hex so the same script always compares and stores the same way. null = not a lock script. */
export function normLockScript(v: unknown): LockScript | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.code_hash !== 'string' || typeof r.hash_type !== 'string' || typeof r.args !== 'string') return null;
  const lock = { code_hash: r.code_hash.toLowerCase(), hash_type: r.hash_type.toLowerCase(), args: r.args.toLowerCase() };
  if (!HASH32_RE.test(lock.code_hash) || !HASH_TYPES.has(lock.hash_type) || !HEX_RE.test(lock.args)) return null;
  if (lock.args.length > 2 + 2 * 256) return null; // far beyond any real lock; keeps junk out of the table
  return lock;
}

/** True when `address` is a practice-money address that pays exactly to `lock`. */
export async function addressMatchesLock(address: string, lock: LockScript): Promise<boolean> {
  if (address.length > 300) return false;
  try {
    const decoded = await ccc.Address.fromString(address, testnet); // throws on a main-network or malformed address
    return decoded.script.eq(ccc.Script.from({ codeHash: lock.code_hash, hashType: lock.hash_type, args: lock.args }));
  } catch {
    return false;
  }
}
