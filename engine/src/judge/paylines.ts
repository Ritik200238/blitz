// Our server's pay lines, read live from our server's wallet (read-only client), matched to our records
// so each one can be labelled "worker", "AI" or "other". If the wallet does not answer, the list comes
// from our own records instead (no balances) with a clear flag.
import { coinOfUdt, PAY } from '../coin.ts';
import { config } from '../config.ts';
import { normPubkey } from '../util.ts';
import type { JCoinId, ExplorerLink, InsidePayLinesRes, PayLineView } from './judge-api.ts';
import { testnetAddressOf } from './ckb-address.ts';
import { addressLink, compact, fundingTxOf, shortId, txLink } from './explorer.ts';
import { hexToNumber, type RpcChannel, type RpcNodeInfo } from './hub-read.ts';
import { demoAiWalletId, serverWallet } from './nodes.ts';
import { roAll } from './ro-db.ts';

export const WALLET_DOWN_MESSAGE = "Our server's wallet is not reachable right now. This list comes from our own records, without live balances.";

/** Fiber's state names (api-reference types: ChannelState) -> the plain words used on screen. */
export function plainState(stateName: string | null | undefined, failed: boolean): PayLineView['state'] {
  if (failed) return 'failed';
  const s = (stateName ?? '').replace(/_/g, '').toLowerCase();
  if (s === 'channelready') return 'ready';
  if (['negotiatingfunding', 'collaboratingfundingtx', 'signingcommitment', 'awaitingtxsignatures', 'awaitingchannelready'].includes(s)) return 'opening';
  if (s === 'shuttingdown') return 'closing';
  if (s === 'closed') return 'closed';
  return 'unknown';
}

interface WorkerLite { channel_coin: string | null; pubkey: string; is_demo: number; judge_code: string | null; channel_state: string; channel_outpoint: string | null; channel_opened_at: number | null }

const STATE_ORDER: Record<PayLineView['state'], number> = { ready: 0, opening: 1, closing: 2, failed: 3, unknown: 4, closed: 5 };
const sortLines = (lines: PayLineView[]) =>
  lines.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.createdAt ?? 0) - (a.createdAt ?? 0));

const fundingLinks = (outpoint: string | null): ExplorerLink[] => compact([txLink(fundingTxOf(outpoint), 'Opened on the chain')]);

function totalsOf(lines: PayLineView[], live: boolean): InsidePayLinesRes['totals'] {
  const ready = lines.filter((l) => l.state === 'ready');
  // Money in our public channel can only go to that public node, so it is not "ready to pay out" to anyone here.
  const payable = ready.filter((l) => l.kind !== 'public');
  return {
    payLines: lines.length,
    ready: ready.length,
    // Totals in the pay coin only: amounts in different coins cannot be added.
    ours: live ? payable.filter((l) => l.coin === PAY.id).reduce((sum, l) => sum + (l.ours ?? 0), 0) : null,
    theirs: live ? payable.filter((l) => l.coin === PAY.id).reduce((sum, l) => sum + (l.theirs ?? 0), 0) : null,
  };
}

function fromWallet(c: RpcChannel, workers: Map<string, WorkerLite>, demoAi: string | null, connected: Set<string> | null): PayLineView {
  const peer = normPubkey(c.pubkey ?? '');
  const worker = workers.get(peer);
  const kind: PayLineView['kind'] = worker ? 'worker' : demoAi && peer === demoAi ? 'ai' : c.is_public ? 'public' : 'other';
  return {
    shortPeerId: shortId(peer),
    kind,
    // The wallet at AI_RPC_URL is our own demo AI, so its pay line is labelled "demo".
    isDemo: worker ? worker.is_demo === 1 : kind === 'ai',
    isJudge: worker ? worker.judge_code != null : false,
    state: plainState(c.state?.state_name, typeof c.failure_detail === 'string' && c.failure_detail.length > 0),
    rawState: typeof c.state?.state_name === 'string' ? c.state.state_name : null,
    coin: coinOfUdt(c.funding_udt_type_script ?? null),
    ours: hexToNumber(c.local_balance),
    theirs: hexToNumber(c.remote_balance),
    pending: hexToNumber(c.offered_tlc_balance) + hexToNumber(c.received_tlc_balance),
    connected: connected ? connected.has(peer) : null,
    createdAt: c.created_at ? hexToNumber(c.created_at) || null : null,
    source: 'wallet',
    links: fundingLinks(c.channel_outpoint),
  };
}

function fromRecords(w: WorkerLite): PayLineView {
  const known = ['opening', 'ready', 'closing', 'closed', 'failed'] as const;
  const state = (known as readonly string[]).includes(w.channel_state) ? (w.channel_state as PayLineView['state']) : 'unknown';
  return {
    shortPeerId: shortId(w.pubkey),
    kind: 'worker',
    isDemo: w.is_demo === 1,
    isJudge: w.judge_code != null,
    state,
    rawState: null,
    coin: (w.channel_coin as JCoinId | null) ?? 'ckb',
    ours: null,
    theirs: null,
    pending: null,
    connected: null,
    createdAt: w.channel_opened_at,
    source: 'records',
    links: fundingLinks(w.channel_outpoint),
  };
}

function serverBlock(info: RpcNodeInfo | null, connectedWallets: number | null): InsidePayLinesRes['server'] {
  const walletId = normPubkey(info?.pubkey ?? config.HUB_PUBKEY ?? '');
  if (!walletId) return null;
  return {
    shortId: shortId(walletId),
    walletId,
    version: info?.version ?? null,
    connectedWallets,
    links: compact([addressLink(testnetAddressOf(info?.default_funding_lock_script), "Our server's wallet on the chain")]),
  };
}

export async function insidePayLines(nowMs: number): Promise<InsidePayLinesRes> {
  const workerRows = roAll<WorkerLite>('SELECT channel_coin, pubkey, is_demo, judge_code, channel_state, channel_outpoint, channel_opened_at FROM workers');
  const workers = new Map(workerRows.map((w) => [normPubkey(w.pubkey), w]));
  const wallet = serverWallet();

  let info: RpcNodeInfo;
  let channels: RpcChannel[];
  try {
    // Both must answer: the list is the point, and the wallet id is needed to label it.
    [info, channels] = await Promise.all([wallet.nodeInfo(), wallet.listChannels(false)]);
  } catch {
    const lines = sortLines(workerRows.filter((w) => w.channel_state !== 'none').map(fromRecords));
    return { checkedAt: nowMs, walletReachable: false, message: WALLET_DOWN_MESSAGE, server: serverBlock(null, null), totals: totalsOf(lines, false), payLines: lines };
  }

  // Nice to have, never a reason to fail: who is connected right now, and which wallet is the demo AI.
  const [peers, demoAi] = await Promise.all([wallet.listPeers().catch(() => null), demoAiWalletId(nowMs)]);
  const connected = peers ? new Set(peers.map((p) => normPubkey(p.pubkey ?? ''))) : null;
  const lines = sortLines(channels.map((c) => fromWallet(c, workers, demoAi, connected)));
  return {
    checkedAt: nowMs,
    walletReachable: true,
    message: null,
    server: serverBlock(info, peers ? peers.length : null),
    totals: totalsOf(lines, true),
    payLines: lines,
  };
}
