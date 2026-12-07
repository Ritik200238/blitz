// Reads on-chain balances from the public CKB testnet RPC. Read-only by the same rule as hub-read.ts:
// one allowed method, checked before anything is sent.
//
// get_cells_capacity (CKB indexer RPC): params [{ script, script_type: "lock" }]
//   -> { capacity: "0x...", block_hash, block_number }. Checked against https://testnet.ckbapp.dev/ on 7 Dec 2026.
import { config } from '../config.ts';
import { NotReadOnlyError, hexToNumber, type RpcScript } from './hub-read.ts';
import { sendJsonRpc } from './rpc-transport.ts';

export const CHAIN_READ_METHODS = Object.freeze(['get_cells_capacity'] as const);
export type ChainReadMethod = (typeof CHAIN_READ_METHODS)[number];
const ALLOWED: ReadonlySet<string> = new Set<string>(CHAIN_READ_METHODS);

export async function chainCall<T>(method: ChainReadMethod, params: readonly unknown[]): Promise<T> {
  if (typeof method !== 'string' || !ALLOWED.has(method)) throw new NotReadOnlyError(String(method));
  return sendJsonRpc<T>(config.CKB_RPC_URL, method, params, { timeoutMs: 6000 });
}

/** Shannons sitting on-chain under one lock script. Throws WalletUnreachableError when the chain cannot be asked. */
export async function onChainBalance(lock: RpcScript): Promise<number> {
  const res = await chainCall<{ capacity: string }>('get_cells_capacity', [
    { script: { code_hash: lock.code_hash, hash_type: lock.hash_type, args: lock.args }, script_type: 'lock' },
  ]);
  return hexToNumber(res?.capacity);
}
