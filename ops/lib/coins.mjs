// The coins Blitz can pay in, for the ops scripts. The same scripts and cell deps as COINS in
// engine/src/contract.ts (check-contract.mjs compares them), and as the Fiber docs give them:
//   RUSD:  the default fnn v0.10.1 testnet config (ops/config/testnet-v0.10.1.yml, udt_whitelist)
//   cWBTC: fiber-docs quick-start/transfer-stablecoin.mdx
// PAY_COIN in ops/.env picks one (default ckb). write-env.mjs hands it to the engine, the screens and the AI.
import { readEnv } from './env.mjs';
import { opsEnvFile } from './paths.mjs';
import { ckbRpc } from './rpc.mjs';

export const UNITS_PER_COIN = 100_000_000n;

export const COINS = {
  ckb: { id: 'ckb', symbol: 'CKB', udt: null, cellDep: null },
  rusd: {
    id: 'rusd',
    symbol: 'RUSD',
    udt: { code_hash: '0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a', hash_type: 'type', args: '0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b' },
    cellDep: { type_id: { code_hash: '0x00000000000000000000000000000000000000000000000000545950455f4944', hash_type: 'type', args: '0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f' } },
  },
  cwbtc: {
    id: 'cwbtc',
    symbol: 'cWBTC',
    udt: { code_hash: '0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb', hash_type: 'type', args: '0x9a1086531ed6dc69e0bd44cef5278e03faf3015b31aff60b08fb87663ce8507100000000' },
    cellDep: { cell_dep: { out_point: { tx_hash: '0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f', index: '0x0' }, dep_type: 'code' } },
  },
};

/** The coin ops/.env names (PAY_COIN), or ckb. Throws on a name we do not know. */
export function payCoin() {
  const id = (readEnv(opsEnvFile).PAY_COIN || 'ckb').trim().toLowerCase();
  if (!COINS[id]) throw new Error(`PAY_COIN=${id} in ops/.env is not one of: ${Object.keys(COINS).join(', ')}`);
  return COINS[id];
}

const low = (s) => String(s).replace(/^0x/i, '').toLowerCase();
export const sameScript = (a, b) => (!a || !b ? !a && !b : low(a.code_hash) === low(b.code_hash) && a.hash_type === b.hash_type && low(a.args) === low(b.args));

/** Is this pay line in the coin? (funding_udt_type_script, absent for CKB) */
export const channelInCoin = (channel, coin) => sameScript(channel?.funding_udt_type_script ?? null, coin.udt);

/**
 * Token units held on-chain under a lock: the sum of the first 16 bytes (u128, little-endian) of every live
 * cell's data with this token's type script (xUDT amount layout, CKB RFC 0052). Indexer get_cells, paged.
 */
export async function onchainToken(lockScript, coin) {
  if (!coin.udt) throw new Error('onchainToken: not a token');
  let total = 0n;
  let after = null;
  for (let page = 0; page < 50; page++) {
    const r = await ckbRpc('get_cells', [{ script: lockScript, script_type: 'lock', filter: { script: coin.udt }, with_data: true }, 'asc', '0x64', after]);
    for (const cell of r.objects ?? []) {
      const data = low(cell.output_data ?? '');
      if (data.length < 32) continue;
      let n = 0n;
      for (let i = 15; i >= 0; i--) n = (n << 8n) | BigInt(parseInt(data.slice(i * 2, i * 2 + 2), 16));
      total += n;
    }
    if (!r.objects || r.objects.length < 100) break;
    after = r.last_cursor;
  }
  return total;
}

/** Whole coins as text: 150000000n -> "1.5". */
export const coinText = (units) => (Number(units) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 });
