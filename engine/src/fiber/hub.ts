// Typed calls to our own Fiber node (the hub), v0.10.1. Only the calls the engine uses.
// Field names and shapes follow reference/repos/fiber-docs/content/docs/api-reference/ and the
// answers our spike scripts got from real nodes. Amounts and times are hex strings ("0x...").
//
// Note: native nodes report channel state "ChannelReady", browser nodes "CHANNEL_READY".
// Always compare with isChannelReady() from util.ts, never with a literal.
import { config } from '../config.ts';
import type { ScriptJson } from '../contract.ts';
import { isChannelReady, normPubkey, toHex } from '../util.ts';
import { makeRpc, type RpcCall } from './rpc.ts';

export interface FiberScript {
  code_hash: string;
  hash_type: string;
  args: string;
}

export interface NodeInfo {
  version: string;
  commit_hash: string;
  /** 66 hex chars, no 0x. */
  pubkey: string;
  node_name: string | null;
  addresses: string[];
  chain_hash: string;
  open_channel_auto_accept_min_ckb_funding_amount: string;
  auto_accept_channel_ckb_funding_amount: string;
  default_funding_lock_script: FiberScript;
  tlc_expiry_delta: string;
  tlc_min_value: string;
  tlc_fee_proportional_millionths: string;
  channel_count: string;
  pending_channel_count: string;
  peers_count: string;
}

export interface PeerInfo {
  pubkey: string;
  address: string;
}

export interface FiberChannel {
  channel_id: string;
  is_public: boolean;
  /** True when the other side opened it. Pay lines we open for workers have this false on the hub. */
  is_acceptor: boolean;
  /** "0x" + funding tx hash (32 bytes) + output index (4 bytes). null until the funding tx is known. */
  channel_outpoint: string | null;
  pubkey: string;
  state: { state_name: string; state_flags?: unknown };
  local_balance: string;
  remote_balance: string;
  /** The token the pay line is in; null/absent for CKB. Balances are then in that token's units. */
  funding_udt_type_script?: ScriptJson | null;
  offered_tlc_balance: string;
  received_tlc_balance: string;
  created_at: string;
  enabled: boolean;
  tlc_expiry_delta: string;
  tlc_fee_proportional_millionths: string;
  /** Only present when opening failed. */
  failure_detail?: string | null;
  /** The closing transaction, once both sides signed it. */
  shutdown_transaction_hash?: string | null;
}

/** One invoice attribute is a single-key object, e.g. {"expiry_time":"0xe10"} or {"hash_algorithm":"sha256"}. */
export type InvoiceAttr = Record<string, unknown>;

export interface FiberInvoice {
  currency: string;
  amount?: string | null;
  signature?: string | null;
  data: {
    /** ms since 1970, hex. */
    timestamp: string;
    payment_hash: string;
    attrs: InvoiceAttr[];
  };
}

export type PaymentStatus = 'Created' | 'Inflight' | 'Success' | 'Failed';

export interface FiberPayment {
  payment_hash: string;
  /** The secret the payee revealed. Present once the payment succeeded. */
  payment_preimage?: string | null;
  status: PaymentStatus;
  created_at: string;
  last_updated_at: string;
  failed_error?: string | null;
  fee: string;
}

export interface OpenChannelParams {
  pubkey: string;
  /** In the pay line's coin: shannons for CKB, token units for a token pay line. */
  fundingAmount: number | bigint;
  /** The token to open the pay line in (Fiber `funding_udt_type_script`); absent for CKB. */
  fundingUdt?: ScriptJson | null;
  /** Worker pay lines are private: they are not announced to the network. */
  isPublic: boolean;
  /** Our fee for forwarding a payment over this pay line, in millionths of the amount (flows/fee.ts). Absent: the node's own default. */
  feeMillionths?: number;
}

export interface NewInvoiceParams {
  amount: number | bigint;
  currency: 'Fibt' | 'Fibb' | 'Fibd';
  description?: string;
  payment_preimage?: string;
  hash_algorithm?: 'sha256' | 'ckb_hash';
  allow_trampoline_routing?: boolean;
  /** seconds */
  expirySeconds?: number;
  /** The token the invoice asks for; null or absent for CKB. */
  udtTypeScript?: FiberScript | null;
}

export type InvoiceStatus = 'Open' | 'Cancelled' | 'Expired' | 'Received' | 'Paid';

export interface Hub {
  nodeInfo(): Promise<NodeInfo>;
  listPeers(): Promise<PeerInfo[]>;
  /** Give `address` (a multiaddr) or `pubkey` (the node then looks the address up itself). */
  connectPeer(target: { address?: string; pubkey?: string; save?: boolean }): Promise<void>;
  openChannel(p: OpenChannelParams): Promise<{ temporary_channel_id: string }>;
  /** Close without the peer's help (fnn shutdown_channel, force). Used only for a restored wallet (flows/recover.ts). */
  forceCloseChannel(channelId: string): Promise<void>;
  /**
   * Drop a channel that is still being opened (fnn abandon_channel). The node itself refuses once coins could be
   * at stake (our funding signature sent, or the funding on-chain), so calling it can never lose money.
   */
  abandonChannel(channelId: string): Promise<void>;
  /** Sets what we take for forwarding a payment over this pay line (fnn update_channel), in millionths of the amount. */
  setChannelFee(channelId: string, feeMillionths: number): Promise<void>;
  /** Open channels, optionally only those with one peer. `includeClosed` adds the closed ones. */
  listChannels(filter?: { pubkey?: string; includeClosed?: boolean }): Promise<FiberChannel[]>;
  /** Channels still being opened, plus those whose opening failed (they carry failure_detail). */
  listPendingChannels(filter?: { pubkey?: string }): Promise<FiberChannel[]>;
  parseInvoice(invoice: string): Promise<FiberInvoice>;
  /** Pays an invoice. The hub is the worker's direct peer, so nothing else is needed (tested: 22-t3-hub-pays-worker). */
  sendPayment(invoice: string): Promise<FiberPayment>;
  getPayment(paymentHash: string): Promise<FiberPayment>;
  /** An invoice the hub is paid on: prepaid top-ups (flows/prepaid.ts), and tests. */
  newInvoice(p: NewInvoiceParams): Promise<{ invoice_address: string; invoice: FiberInvoice }>;
  /** One of the hub's own invoices and whether it was paid (fnn v0.10.1 RPC get_invoice). */
  getInvoice(paymentHash: string): Promise<{ invoice_address: string; status: InvoiceStatus }>;
}

/** Fiber's `Pubkey` is written without 0x; it accepts both, we send the documented form. */
const rpcPubkey = (p: string) => normPubkey(p);

export function makeHub(call: RpcCall): Hub {
  return {
    nodeInfo: () => call<NodeInfo>('node_info'),

    listPeers: async () => (await call<{ peers: PeerInfo[] }>('list_peers')).peers ?? [],

    connectPeer: async (target) => {
      const params: Record<string, unknown> = {};
      if (target.address) params.address = target.address;
      if (target.pubkey) params.pubkey = rpcPubkey(target.pubkey);
      if (target.save !== undefined) params.save = target.save;
      await call('connect_peer', [params]);
    },

    openChannel: (p) =>
      call<{ temporary_channel_id: string }>('open_channel', [
        {
          pubkey: rpcPubkey(p.pubkey),
          funding_amount: toHex(p.fundingAmount),
          public: p.isPublic,
          ...(p.fundingUdt ? { funding_udt_type_script: p.fundingUdt } : {}),
          ...(p.feeMillionths === undefined ? {} : { tlc_fee_proportional_millionths: toHex(p.feeMillionths) }),
        },
      ]),

    forceCloseChannel: async (channelId) => {
      await call('shutdown_channel', [{ channel_id: channelId, force: true }]);
    },

    setChannelFee: async (channelId, feeMillionths) => {
      await call('update_channel', [{ channel_id: channelId, tlc_fee_proportional_millionths: toHex(feeMillionths) }]);
    },

    abandonChannel: async (channelId) => {
      await call('abandon_channel', [{ channel_id: channelId }]);
    },

    listChannels: async (filter = {}) => {
      const params: Record<string, unknown> = {};
      if (filter.pubkey) params.pubkey = rpcPubkey(filter.pubkey);
      if (filter.includeClosed) params.include_closed = true;
      return (await call<{ channels: FiberChannel[] }>('list_channels', [params])).channels ?? [];
    },

    listPendingChannels: async (filter = {}) => {
      const params: Record<string, unknown> = { only_pending: true };
      if (filter.pubkey) params.pubkey = rpcPubkey(filter.pubkey);
      return (await call<{ channels: FiberChannel[] }>('list_channels', [params])).channels ?? [];
    },

    parseInvoice: async (invoice) => (await call<{ invoice: FiberInvoice }>('parse_invoice', [{ invoice }])).invoice,

    sendPayment: (invoice) => call<FiberPayment>('send_payment', [{ invoice }]),

    getPayment: (paymentHash) => call<FiberPayment>('get_payment', [{ payment_hash: paymentHash }]),

    newInvoice: (p) => {
      const params: Record<string, unknown> = { amount: toHex(p.amount), currency: p.currency };
      if (p.description !== undefined) params.description = p.description;
      if (p.payment_preimage !== undefined) params.payment_preimage = p.payment_preimage;
      if (p.hash_algorithm !== undefined) params.hash_algorithm = p.hash_algorithm;
      if (p.allow_trampoline_routing !== undefined) params.allow_trampoline_routing = p.allow_trampoline_routing;
      if (p.expirySeconds !== undefined) params.expiry = toHex(p.expirySeconds);
      if (p.udtTypeScript) params.udt_type_script = p.udtTypeScript;
      return call<{ invoice_address: string; invoice: FiberInvoice }>('new_invoice', [params]);
    },

    getInvoice: (paymentHash) => call<{ invoice_address: string; status: InvoiceStatus }>('get_invoice', [{ payment_hash: paymentHash }]),
  };
}

/** A channel that is being closed or is closed can never carry a payment again. */
export const isChannelEnding = (c: FiberChannel): boolean => /^(shutting_?down|closed)$/i.test(c.state.state_name);
export const isChannelClosed = (c: FiberChannel): boolean => /^closed$/i.test(c.state.state_name);
/** Closed without both sides agreeing: each side's money stays locked on the chain for a waiting time, then each
 *  side's watchtower collects it. For a worker that watchtower is our safety watcher, so it lands with us. */
export const isForcedClose = (c: FiberChannel): boolean => /UNCOOPERATIVE|WAITING_COMMITMENT_CONFIRMATION/i.test(String(c.state.state_flags ?? ''));

/** Channels that are usable or still on their way to being usable. */
export const liveChannels = (channels: FiberChannel[]): FiberChannel[] => channels.filter((c) => !isChannelEnding(c));

/** The ready channel with one peer, if there is one. */
export const readyChannel = (channels: FiberChannel[]): FiberChannel | undefined =>
  channels.find((c) => isChannelReady(c.state.state_name) && Boolean(c.channel_outpoint));

/** Is this wallet connected to the hub right now? */
export const peerConnected = (peers: PeerInfo[], pubkey: string): boolean => {
  const want = normPubkey(pubkey);
  return peers.some((p) => normPubkey(p.pubkey) === want);
};

// ---- the one hub the engine talks to ----
let hub: Hub | undefined;
let hubPubkeyCache: string | undefined;

export function getHub(): Hub {
  if (!hub) hub = makeHub(makeRpc(config.HUB_RPC_URL));
  return hub;
}

/** Tests put a hub built on a fake RPC here. `null` goes back to the real one. */
export function setHubForTests(h: Hub | null): void {
  hub = h ?? undefined;
  hubPubkeyCache = undefined;
}

/** The hub's own wallet id (66 hex, no 0x). From the settings when given, else asked once from the node. */
export async function hubPubkey(): Promise<string> {
  if (hubPubkeyCache) return hubPubkeyCache;
  const fromConfig = normPubkey(config.HUB_PUBKEY);
  hubPubkeyCache = fromConfig || normPubkey((await getHub().nodeInfo()).pubkey);
  return hubPubkeyCache;
}
