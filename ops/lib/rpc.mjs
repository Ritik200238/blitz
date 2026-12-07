// Calls to a Fiber node's JSON-RPC and to the CKB chain's JSON-RPC, plus the few
// conversions every script needs. Same calls our tested spike scripts used (spike/fl.py).
import crypto from 'node:crypto';
import { CKB_RPC_URL } from './paths.mjs';

export const SHANNONS_PER_CKB = 100_000_000n;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Number -> the 0x hex string Fiber RPC wants. */
export const hex = (n) => `0x${BigInt(n).toString(16)}`;
/** CKB (may have decimals, e.g. 0.05) -> shannons as bigint. Done on text so 0.05 is exact. */
export function shannons(ckb) {
  const [whole, frac = ''] = String(ckb).split('.');
  return BigInt(whole) * SHANNONS_PER_CKB + BigInt((frac + '00000000').slice(0, 8));
}
/** 0x hex shannons -> CKB as a plain number (for printing only). */
export const toCkb = (h) => Number(BigInt(h ?? 0)) / 1e8;
export const strip0x = (s) => String(s).replace(/^0x/i, '').toLowerCase();
export const samePubkey = (a, b) => Boolean(a && b) && strip0x(a) === strip0x(b);

/** One Fiber JSON-RPC call. Params are one object in an array, or nothing. Throws on an RPC error. */
export async function fiber(url, method, params, { timeoutMs = 60_000 } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params === undefined ? [] : [params] }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error).slice(0, 600)}`);
  return body.result;
}

/** True when the node's RPC answers node_info. */
export async function answers(url) {
  try {
    await fiber(url, 'node_info', undefined, { timeoutMs: 4000 });
    return true;
  } catch {
    return false;
  }
}

/** One CKB chain JSON-RPC call (public testnet RPC). */
export async function ckbRpc(method, params) {
  const res = await fetch(CKB_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`ckb ${method}: ${JSON.stringify(body.error).slice(0, 400)}`);
  return body.result;
}

/** Total CKB sitting on-chain under a lock script (what the address owns outside of pay lines). */
export async function onchainCkb(lockScript) {
  const r = await ckbRpc('get_cells_capacity', [{ script: lockScript, script_type: 'lock' }]);
  return r ? toCkb(r.capacity) : 0;
}

/**
 * A node's P2P id ("Qm...") from its pubkey. node_info does not return it for a node
 * that announces no address, and the browser needs it in the address it dials.
 * It is base58(0x12 0x20 sha256(compressed pubkey)); checked against a spike node whose
 * id we knew (pubkey 02c9d658...af78 -> QmQfwYrCCbFpZAEXAz3mutC1M7oynprrLtPDF7TRCRyD94).
 */
export function peerIdFromPubkey(pubkey) {
  const digest = crypto.createHash('sha256').update(Buffer.from(strip0x(pubkey), 'hex')).digest();
  return base58(Buffer.concat([Buffer.from([0x12, 0x20]), digest]));
}
function base58(buf) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt('0x' + buf.toString('hex'));
  let out = '';
  while (n > 0n) {
    out = alphabet[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const byte of buf) {
    if (byte !== 0) break;
    out = '1' + out;
  }
  return out;
}

/** Pay line state names changed between fnn versions (CHANNEL_READY -> ChannelReady); accept both. */
export const isReady = (channel) => /^channel_?ready$/i.test(channel?.state?.state_name ?? '');

/** Open pay lines between a node and one peer. */
export async function channelsWith(url, peerPubkey) {
  const { channels } = await fiber(url, 'list_channels', { include_closed: false });
  return channels.filter((c) => samePubkey(c.pubkey, peerPubkey));
}

/** Is `peerPubkey` in this node's connected-peer list right now? A wrong address gives no error, so always check. */
export async function hasPeer(url, peerPubkey) {
  const { peers } = await fiber(url, 'list_peers');
  return peers.some((p) => samePubkey(p.pubkey, peerPubkey));
}

/**
 * Connect `fromUrl` to a peer and wait until both sides list each other.
 * Needed after every restart: nodes do not pay until they are reconnected (BUILD-PLAN section 9).
 */
export async function connectAndVerify({ fromUrl, toUrl, toPubkey, toAddress, fromPubkey, timeoutMs = 60_000 }) {
  const t0 = Date.now();
  let lastError = '';
  let attempts = 0;
  while (Date.now() - t0 < timeoutMs) {
    if ((await hasPeer(fromUrl, toPubkey)) && (await hasPeer(toUrl, fromPubkey))) {
      return { ok: true, attempts, ms: Date.now() - t0 };
    }
    // Ask again every 5 s only: a connect call returns before the handshake ends.
    if (attempts === 0 || Date.now() - t0 > attempts * 5000) {
      attempts += 1;
      try {
        await fiber(fromUrl, 'connect_peer', { address: toAddress, save: true });
      } catch (e) {
        lastError = String(e.message ?? e);
      }
    }
    await sleep(500);
  }
  return { ok: false, attempts, ms: Date.now() - t0, lastError };
}
