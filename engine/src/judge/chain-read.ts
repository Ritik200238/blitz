// Reads on-chain balances from the public CKB testnet RPC. Read-only by the same rule as hub-read.ts:
// one allowed method, checked before anything is sent.
//
// get_cells_capacity (CKB indexer RPC): params [{ script, script_type: "lock" }]
//   -> { capacity: "0x...", block_hash, block_number }. Checked against https://testnet.ckbapp.dev/ on 7 Dec 2026.
import { config } from '../config.ts';
import { NotReadOnlyError, hexToNumber, type RpcScript } from './hub-read.ts';
import { sendJsonRpc } from './rpc-transport.ts';

export const CHAIN_READ_METHODS = Object.freeze(['get_cells_capacity', 'get_cells'] as const);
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

/**
 * Shannons in plain cells only (no type script, no data). Only these can fund a new pay line or starting coins: the
 * CKB inside a token cell stays with the token. Seen live on 10 Dec: our server's wallet held 1079 CKB, of which only
 * 203 were plain, and every new pay line failed with "capacity not enough".
 */
export async function onChainPlainBalance(lock: RpcScript): Promise<number> {
  const res = await chainCall<{ capacity: string }>('get_cells_capacity', [
    {
      script: { code_hash: lock.code_hash, hash_type: lock.hash_type, args: lock.args },
      script_type: 'lock',
      filter: { script_len_range: ['0x0', '0x1'], output_data_len_range: ['0x0', '0x1'] },
    },
  ]);
  return hexToNumber(res?.capacity);
}

/**
 * A token's amount held on-chain under one lock: the sum over its live cells of the first 16 bytes of the
 * cell data, a little-endian u128 (the xUDT/sUDT amount layout, CKB RFC 0052). Indexer get_cells, filtered by
 * the token's type script, paged. Throws when the chain cannot be asked.
 */
export async function onChainTokenBalance(lock: RpcScript, udt: RpcScript): Promise<number> {
  let total = 0n;
  let after: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const res: { objects: { output_data: string }[]; last_cursor: string } = await chainCall('get_cells', [
      {
        script: { code_hash: lock.code_hash, hash_type: lock.hash_type, args: lock.args },
        script_type: 'lock',
        filter: { script: { code_hash: udt.code_hash, hash_type: udt.hash_type, args: udt.args } },
        with_data: true,
      },
      'asc',
      '0x64',
      after,
    ]);
    for (const cell of res.objects ?? []) total += udtAmount(cell.output_data);
    if (!res.objects || res.objects.length < 100) break;
    after = res.last_cursor;
  }
  return Number(total);
}

/** The u128 little-endian amount at the start of a token cell's data; 0 when the data is too short. */
export function udtAmount(data: string): bigint {
  const hex = data.replace(/^0x/i, '');
  if (hex.length < 32) return 0n;
  let n = 0n;
  for (let i = 15; i >= 0; i -= 1) n = (n << 8n) | BigInt(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return n;
}
