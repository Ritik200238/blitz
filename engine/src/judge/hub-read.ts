// A Fiber RPC client that can only READ.
//
// Why this file exists: the Inside view and the admin budget page must never be able to move money
// (BUILD-PLAN 7.2: "no button on it can move money"). So they do not use the engine's normal Fiber
// client (engine/src/fiber/**, which can pay and open pay lines). They use this one, and this one
// refuses every method that is not on the short list below BEFORE anything is sent.
//
// Method names and shapes: reference/repos/fiber-docs/content/docs/api-reference/
//   node/info.mdx (node_info), channels/channel.mdx (list_channels), node/peer.mdx (list_peers),
//   network/graph.mdx (graph_nodes, graph_channels). All five are "read" rules in
//   reference/repos/fiber/docs/biscuit-auth.md, so a read-only access token is enough for them.
import { sendJsonRpc, type TransportOptions } from './rpc-transport.ts';

export { WalletUnreachableError, setRpcFetchForTests, type FetchFn } from './rpc-transport.ts';

/** The only methods this client will ever send. Frozen so nothing can add to it at run time. */
export const READ_METHODS = Object.freeze(['node_info', 'list_channels', 'list_peers', 'graph_nodes', 'graph_channels'] as const);
export type ReadMethod = (typeof READ_METHODS)[number];
const ALLOWED: ReadonlySet<string> = new Set<string>(READ_METHODS);

/** Thrown, without sending anything, when a method is not on the read list. */
export class NotReadOnlyError extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`"${method}" is not a read-only method. This client can only read.`);
    this.name = 'NotReadOnlyError';
    this.method = method;
  }
}

// ---- Shapes (only the fields we read; all numbers arrive as hex strings) ----
export interface RpcScript { code_hash: string; hash_type: string; args: string }
export interface RpcNodeInfo {
  version: string;
  commit_hash?: string;
  pubkey: string; // hex, no 0x
  node_name?: string | null;
  addresses?: string[];
  default_funding_lock_script?: RpcScript;
  channel_count?: string;
  pending_channel_count?: string;
  peers_count?: string;
}
export interface RpcChannel {
  channel_id: string;
  is_public: boolean;
  is_acceptor?: boolean;
  /** 0x + 64 hex (funding transaction hash) + 8 hex (output index). null until the funding transaction exists. */
  channel_outpoint: string | null;
  pubkey: string;
  /** Native nodes: { state_name: "ChannelReady", state_flags?: ... } */
  state: { state_name: string; state_flags?: unknown };
  local_balance: string;
  remote_balance: string;
  /** The token the pay line is in; null/absent for CKB. Balances are then in that token's units. */
  funding_udt_type_script?: { code_hash: string; hash_type: 'type' | 'data' | 'data1' | 'data2'; args: string } | null;
  offered_tlc_balance?: string;
  received_tlc_balance?: string;
  created_at?: string;
  enabled?: boolean;
  failure_detail?: string | null;
}
export interface RpcPeer { pubkey: string; address: string }

export interface ReadClient {
  readonly url: string;
  /** Sends one read call. Throws NotReadOnlyError for anything not on READ_METHODS. */
  call<T>(method: ReadMethod, params?: readonly unknown[]): Promise<T>;
  nodeInfo(): Promise<RpcNodeInfo>;
  /** Every pay line; open ones only unless includeClosed is set. */
  listChannels(includeClosed?: boolean): Promise<RpcChannel[]>;
  listPeers(): Promise<RpcPeer[]>;
}

export function makeReadClient(url: string, options: TransportOptions = {}): ReadClient {
  async function call<T>(method: ReadMethod, params: readonly unknown[] = []): Promise<T> {
    // The guard. A type cast can get past TypeScript, so this is checked again while running.
    if (typeof method !== 'string' || !ALLOWED.has(method)) throw new NotReadOnlyError(String(method));
    if (!Array.isArray(params)) throw new NotReadOnlyError(`${method} with params that are not a list`);
    return sendJsonRpc<T>(url, method, params, options);
  }
  return {
    url,
    call,
    nodeInfo: () => call<RpcNodeInfo>('node_info', []),
    listChannels: async (includeClosed = false) =>
      (await call<{ channels?: RpcChannel[] }>('list_channels', [{ include_closed: includeClosed }])).channels ?? [],
    listPeers: async () => (await call<{ peers?: RpcPeer[] }>('list_peers', [])).peers ?? [],
  };
}

/** Hex quantity ("0x1dcd6500") -> number. Anything unreadable -> 0. */
export function hexToNumber(hex: string | null | undefined): number {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]+$/.test(hex)) return 0;
  return Number(BigInt(hex));
}
