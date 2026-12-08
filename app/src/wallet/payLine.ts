// Reads the pay line with our server out of the node's channel list. Pure functions, no node calls.

import type { CoinInfo } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { hexToNumber, samePubkey, toHex, fromHex } from './hex';
import type { RawChannel } from './node';
import type { PayLineView } from './types';

export const NO_PAY_LINE: PayLineView = { state: 'none', local: 0, remote: 0, outpoint: null, channelId: null };

/** "CHANNEL_READY", "ChannelReady" and "channel_ready" all become "CHANNEL_READY". */
export function stateName(channel: RawChannel): string {
  const raw = channel.state?.state_name ?? '';
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toUpperCase();
}

function stateFlags(channel: RawChannel): string {
  const flags = channel.state?.state_flags;
  if (!flags) return '';
  return (Array.isArray(flags) ? flags.join('|') : String(flags)).toUpperCase();
}

const OPENING = new Set(['NEGOTIATING_FUNDING', 'COLLABORATING_FUNDING_TX', 'SIGNING_COMMITMENT', 'AWAITING_TX_SIGNATURES', 'AWAITING_CHANNEL_READY']);

/** The pay line never came to exist (the opening was dropped). The server will try again. */
function openingFailed(channel: RawChannel): boolean {
  if (stateName(channel) !== 'CLOSED') return false;
  const flags = stateFlags(channel);
  return flags.includes('FUNDING_ABORTED') || flags.includes('ABANDONED');
}

export function viewState(channel: RawChannel): PayLineView['state'] {
  const name = stateName(channel);
  if (name === 'CHANNEL_READY') return 'ready';
  if (OPENING.has(name)) return 'opening';
  if (name === 'SHUTTING_DOWN') return 'closing';
  if (name === 'CLOSED') return openingFailed(channel) ? 'none' : 'closed';
  // STALE (the node is re-checking the pay line with our server after a restore) and anything new:
  // not usable for pay yet, so show it as still getting ready.
  return 'opening';
}

/** The node reports the pay line's on-chain id as one hex string: 32-byte tx hash + 4-byte index (little endian). */
export function outpointString(outpoint: RawChannel['channel_outpoint']): string | null {
  if (!outpoint) return null;
  if (typeof outpoint === 'string') return outpoint;
  try {
    const index = hexToNumber(outpoint.index);
    const le = new Uint8Array(4);
    new DataView(le.buffer).setUint32(0, index, true);
    return `0x${toHex(fromHex(outpoint.tx_hash))}${toHex(le)}`;
  } catch {
    return null;
  }
}

export function toView(channel: RawChannel): PayLineView {
  return {
    state: viewState(channel),
    local: hexToNumber(channel.local_balance),
    remote: hexToNumber(channel.remote_balance),
    outpoint: outpointString(channel.channel_outpoint),
    channelId: channel.channel_id ?? null,
  };
}

const RANK: Record<PayLineView['state'], number> = { ready: 5, opening: 4, closing: 3, closed: 2, none: 0 };

/**
 * Picks the one pay line to show: a ready one first, then one that is opening, closing, closed.
 * `channels` is the normal list (with closed ones); `pending` is the list of pay lines still being opened,
 * which also holds requests from our server that this wallet has not answered yet.
 */
export function pickPayLine(channels: RawChannel[], pending: RawChannel[], hubPubkey: string): PayLineView {
  let best: PayLineView = NO_PAY_LINE;
  const seen = new Set<string>();
  for (const channel of [...channels, ...pending]) {
    if (!samePubkey(channel.pubkey, hubPubkey) || !inCoin(channel)) continue;
    if (seen.has(channel.channel_id)) continue;
    seen.add(channel.channel_id);
    const view = toView(channel);
    if (RANK[view.state] > RANK[best.state]) best = view;
  }
  return best;
}

/** True when the pay line is in this coin (a token's type script, or CKB when the coin has none). */
export function inCoin(channel: RawChannel, coin: CoinInfo = SCREEN_COIN): boolean {
  const f = channel.funding_udt_type_script ?? null;
  if (!coin.udt || !f) return !coin.udt && !f;
  const low = (x: string) => x.replace(/^0x/i, '').toLowerCase();
  return low(f.code_hash) === low(coin.udt.code_hash) && f.hash_type === coin.udt.hash_type && low(f.args) === low(coin.udt.args);
}

/** The ready pay line with our server in the pay coin. One in an older coin cannot be paid over. */
export function readyChannel(channels: RawChannel[], hubPubkey: string, coin: CoinInfo = SCREEN_COIN): RawChannel | null {
  return channels.find((c) => samePubkey(c.pubkey, hubPubkey) && stateName(c) === 'CHANNEL_READY' && inCoin(c, coin)) ?? null;
}

/** Every ready pay line with our server, in any coin: cash-out empties them all. */
export function readyChannelsAnyCoin(channels: RawChannel[], hubPubkey: string): RawChannel[] {
  return channels.filter((c) => samePubkey(c.pubkey, hubPubkey) && stateName(c) === 'CHANNEL_READY');
}

/**
 * A pay line request from our server that this wallet has not answered. The node lists these (only in the
 * "pending" list) as NEGOTIATING_FUNDING with nothing put in by us and no on-chain id
 * (fiber crates/fiber-lib/src/rpc/channel.rs, pending_accept_channel_to_rpc).
 */
export function isUnansweredRequest(channel: RawChannel, hubPubkey: string): boolean {
  return (
    samePubkey(channel.pubkey, hubPubkey) &&
    channel.is_acceptor === true &&
    stateName(channel) === 'NEGOTIATING_FUNDING' &&
    hexToNumber(channel.local_balance) === 0 &&
    !channel.channel_outpoint
  );
  // If this ever matches a request the node is already answering by itself, the extra "accept" is refused
  // by the node and nothing else happens.
}

export function samePayLine(a: PayLineView, b: PayLineView): boolean {
  return a.state === b.state && a.local === b.local && a.remote === b.remote && a.outpoint === b.outpoint && a.channelId === b.channelId;
}
