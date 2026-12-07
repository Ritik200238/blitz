// Links to the public CKB testnet explorer. A link is only made from a real transaction hash or address;
// a pay line payment itself happens off the chain and has no transaction to link to.
import { EXPLORER_BASE, type ExplorerLink } from './judge-api.ts';

const TX_HASH = /^0x[0-9a-f]{64}$/;
// CKB testnet addresses: "ckt1" + bech32 characters.
const TESTNET_ADDRESS = /^ckt1[02-9ac-hj-np-z]{20,200}$/;

export function txLink(hash: string | null | undefined, label: string): ExplorerLink | null {
  const h = typeof hash === 'string' ? hash.trim().toLowerCase() : '';
  const withPrefix = h.startsWith('0x') ? h : `0x${h}`;
  if (!TX_HASH.test(withPrefix)) return null;
  return { kind: 'transaction', label, url: `${EXPLORER_BASE}/transaction/${withPrefix}` };
}

export function addressLink(address: string | null | undefined, label: string): ExplorerLink | null {
  const a = typeof address === 'string' ? address.trim() : '';
  if (!TESTNET_ADDRESS.test(a)) return null;
  return { kind: 'address', label, url: `${EXPLORER_BASE}/address/${a}` };
}

/**
 * A pay line's outpoint is "0x" + the funding transaction hash (64 hex) + the output index (8 hex).
 * (Seen on testnet in spike/: e.g. 0x0682...34a200000000.) Returns the transaction hash, or null.
 */
export function fundingTxOf(outpoint: string | null | undefined): string | null {
  if (typeof outpoint !== 'string') return null;
  const m = outpoint.trim().toLowerCase().match(/^0x([0-9a-f]{64})[0-9a-f]{8}$/);
  return m ? `0x${m[1]}` : null;
}

export const compact = (links: (ExplorerLink | null)[]): ExplorerLink[] => links.filter((l): l is ExplorerLink => l !== null);

/** "02ab12cd…9f3c": enough to recognise a wallet, not the full id. */
export function shortId(pubkey: string | null | undefined): string {
  const p = (pubkey ?? '').replace(/^0x/i, '').toLowerCase();
  if (p.length <= 12) return p;
  return `${p.slice(0, 8)}…${p.slice(-4)}`;
}
