// What a worker's own wallet address holds on the CKB chain, read from the chain itself.
// The pay line's balance comes from the wallet's node, which can lag after a forced close; the chain cannot
// (BUILD-PLAN section 9: "old balance shown after a forced close: check the chain too").
import type { OnChainRes } from '../contract.ts';
import { config } from '../config.ts';
import { makeRpc, type RpcCall } from './rpc.ts';
import { PAY } from '../coin.ts';
import { udtAmount } from '../judge/chain-read.ts';

interface Lock { code_hash: string; hash_type: string; args: string }

/** One answer per address for this long: a balance only changes once a block is added (about every 10 s). */
const CACHE_MS = 10_000;
const cache = new Map<string, { at: number; res: OnChainRes }>();
let rpc: RpcCall | undefined;

export async function onChainBalance(address: string, lock: Lock, at: number): Promise<OnChainRes> {
  const hit = cache.get(address);
  if (hit && at - hit.at < CACHE_MS) return hit.res;
  rpc ??= makeRpc(config.CKB_RPC_URL, { timeoutMs: 15_000 });
  // Indexer call: the total capacity of every live cell this lock owns.
  const r = await rpc<{ capacity: string; block_number: string }>('get_cells_capacity', [{ script: lock, script_type: 'lock' }]);
  const coinUnits = PAY.udt ? await tokenBalance(rpc, lock, PAY.udt) : null;
  const res: OnChainRes = { address, shannons: Number(BigInt(r.capacity)), blockNumber: Number(BigInt(r.block_number)), coin: PAY.id, coinUnits };
  if (cache.size > 5_000) cache.clear();
  cache.set(address, { at, res });
  return res;
}

/**
 * Plain CKB under a lock: cells with no type script and no data. Only these can fund a new pay line: Fiber's
 * funding builder skips cells that carry a token (fiber-lib ckb/funding/funding_tx.rs, UDT inputs are only
 * collected when the wallet puts in token units, and ours put in none). After a token pay line closes, the
 * wallet's CKB comes back inside its token cell, so the total balance says "enough" while a new line fails.
 */
export async function plainCkbShannons(lock: Lock): Promise<number> {
  rpc ??= makeRpc(config.CKB_RPC_URL, { timeoutMs: 15_000 });
  const r = await rpc<{ capacity: string }>('get_cells_capacity', [
    { script: lock, script_type: 'lock', filter: { script_len_range: ['0x0', '0x1'], output_data_len_range: ['0x0', '0x1'] } },
  ]);
  return Number(BigInt(r.capacity));
}

/**
 * Has this transaction been put into a block, AND has the chain node's index (which is where wallets look for
 * their coins) caught up to that block? (Not "accepted into the pool": its inputs are then spent for good and its
 * outputs exist, so the next transaction built from the same wallet sees the real picture. A node that builds one
 * from an index that is a block behind picks a coin that is already spent: "conflicts with one in the pool", seen
 * live on 10 Dec with a plain 4 s wait.) Unknown or unreachable counts as not yet.
 */
export async function txCommitted(txHash: string): Promise<boolean> {
  rpc ??= makeRpc(config.CKB_RPC_URL, { timeoutMs: 15_000 });
  try {
    const r = await rpc<{ tx_status?: { status?: string; block_number?: string } } | null>('get_transaction', [txHash]);
    if (r?.tx_status?.status !== 'committed' || typeof r.tx_status.block_number !== 'string') return false;
    const tip = await rpc<{ block_number: string }>('get_indexer_tip', []);
    return BigInt(tip.block_number) >= BigInt(r.tx_status.block_number);
  } catch {
    return false;
  }
}

/** The pay token held under a lock: indexer get_cells filtered by the token's type script, amounts summed. */
async function tokenBalance(call: RpcCall, lock: Lock, udt: Lock): Promise<number> {
  let total = 0n;
  let after: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const r: { objects: { output_data: string }[]; last_cursor: string } = await call('get_cells', [
      { script: lock, script_type: 'lock', filter: { script: udt }, with_data: true },
      'asc',
      '0x64',
      after,
    ]);
    for (const cell of r.objects ?? []) total += udtAmount(cell.output_data);
    if (!r.objects || r.objects.length < 100) break;
    after = r.last_cursor;
  }
  return Number(total);
}
