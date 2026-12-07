// What a worker's own wallet address holds on the CKB chain, read from the chain itself.
// The pay line's balance comes from the wallet's node, which can lag after a forced close; the chain cannot
// (BUILD-PLAN section 9: "old balance shown after a forced close: check the chain too").
import type { OnChainRes } from '../contract.ts';
import { config } from '../config.ts';
import { makeRpc, type RpcCall } from './rpc.ts';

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
  const res: OnChainRes = { address, shannons: Number(BigInt(r.capacity)), blockNumber: Number(BigInt(r.block_number)) };
  if (cache.size > 5_000) cache.clear();
  cache.set(address, { at, res });
  return res;
}
