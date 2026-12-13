// Boots the wallet's node (a full Fiber node compiled to WebAssembly) inside the page.
//
// Follows fiber-docs build/sdk/wasm-node.mdx and build/connect-wasm-node.mdx, and our own tested page
// spike/browser-test/hub-app/app/w/page.tsx (same SDK and versions).
//
// The SDK is imported here with import(), never at the top of a file, so that server rendering and
// `next build` never load it (it needs Worker, SharedArrayBuffer and IndexedDB).

import type { FiberBrowserNode, FiberWasmFactory, UdtWhitelistEntry } from '@fiber-pay/sdk/browser';
import type { CoinInfo } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';
import { strip0x } from './hex';
import type { WalletKeys } from './keys';

/**
 * The testnet fix (fiber-docs build/connect-wasm-node.mdx, "Testnet configuration for 0.10.1"):
 * SDK 0.3.1 builds a testnet config with an out-of-date "auth" cell reference. With it, the wallet cannot
 * take part in a pay line on testnet. It must be replaced with the one from the official 0.10.1 testnet config.
 */
const OBSOLETE_AUTH_TX = '0x5a5288769cecde6451cb5d301416c297a6da43dc3ac2f3253542b4082478b19b';
const TESTNET_AUTH_TX = '0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7';

/** The node's answers, as far as this wallet reads them. Looser than the SDK's types, which do not match
 *  the real JSON everywhere (for example channel_outpoint is a string, not an object). */
export interface RawScript {
  code_hash: string;
  hash_type: string;
  args: string;
}
export interface RawNodeInfo {
  pubkey: string;
  version?: string;
  default_funding_lock_script: RawScript;
  open_channel_auto_accept_min_ckb_funding_amount?: string;
  auto_accept_channel_ckb_funding_amount?: string;
}
export interface RawChannel {
  channel_id: string;
  is_acceptor?: boolean;
  is_public?: boolean;
  channel_outpoint: string | { tx_hash: string; index: string } | null;
  pubkey: string;
  state: { state_name: string; state_flags?: string | string[] };
  local_balance: string;
  remote_balance: string;
  /** The token the pay line is in; null/absent for CKB. Balances are then in that token's units. */
  funding_udt_type_script?: { code_hash: string; hash_type: string; args: string } | null;
  enabled?: boolean;
  tlc_expiry_delta: string;
  tlc_fee_proportional_millionths: string;
  shutdown_transaction_hash?: string | null;
  failure_detail?: string | null;
}
export interface RawPeer {
  pubkey: string;
  address?: string;
}
export interface RawInvoiceResult {
  invoice_address: string;
  invoice: { data: { payment_hash: string } };
  status?: string;
}

/** What boot reports about the config it handed to the node. No secrets in here. */
export interface ConfigReport {
  authFixApplied: number; // how many places were corrected
  watcherConfigured: boolean;
  /** The node does not copy the whole Fiber network map (see turnOffNetworkMap). */
  networkMapOff: boolean;
}

/** Counts calls at the last step before the node, to prove they never overlap. */
export interface NodeCallStats {
  total: number;
  running: number;
  maxRunning: number;
}

export interface BootedNode {
  node: FiberBrowserNode;
  info: RawNodeInfo;
  address: string;
  config: ConfigReport;
  calls: NodeCallStats;
  /** Where the start time went (ms): loading the code, then starting the node. */
  timings: { loadMs: number; nodeStartMs: number };
}

export class ConfigPatchError extends Error {
  constructor(what: string) {
    super(`wallet config: ${what}`);
    this.name = 'ConfigPatchError';
  }
}

/** Applies the testnet fix. Throws if the config does not look the way the fix expects. */
/**
 * The pay coin's token for the wallet's udt_whitelist (Fiber config), so it can join a pay line in that token
 * and make invoices in it. Without an entry the SDK lists RUSD only (sdk dist, TESTNET_RUSD_UDT), and that
 * entry only auto-accepts a pay line of 10 RUSD or more. Ours start smaller, and the only peer this wallet
 * ever has is our server's wallet (no bootnodes; a browser cannot be dialled), so any amount is accepted.
 * Fiber: is_udt_type_auto_accept in fiber-lib ckb/contracts.rs (amount >= auto_accept_amount).
 */
export function udtConfig(coin: CoinInfo): { udtWhitelist?: UdtWhitelistEntry[] } {
  if (!coin.udt || !coin.udtCellDep) return {};
  const dep = coin.udtCellDep;
  const cellDep =
    'type_id' in dep
      ? { typeId: dep.type_id }
      : { cellDep: { outPoint: { txHash: dep.cell_dep.out_point.tx_hash, index: dep.cell_dep.out_point.index }, depType: dep.cell_dep.dep_type } };
  // The SDK's Script type wants 0x-template strings; ours are the same values as plain strings.
  return { udtWhitelist: [{ name: coin.symbol, script: coin.udt, cellDeps: [cellDep], autoAcceptAmount: '1' } as unknown as UdtWhitelistEntry] };
}

export function applyTestnetFix(config: string): { config: string; replaced: number } {
  if (!/^\s*chain:\s*testnet\s*$/m.test(config)) throw new ConfigPatchError('this is not a testnet config');
  const replaced = config.split(OBSOLETE_AUTH_TX).length - 1;
  if (replaced === 0) {
    // Either the SDK changed (then this fix must be re-checked against the docs) or the config is wrong.
    // Do not start a wallet on a config we do not understand.
    throw new ConfigPatchError('the setting the testnet fix replaces was not found');
  }
  const fixed = config.replaceAll(OBSOLETE_AUTH_TX, TESTNET_AUTH_TX);
  if (fixed.includes(OBSOLETE_AUTH_TX) || fixed.split(TESTNET_AUTH_TX).length - 1 < replaced) {
    throw new ConfigPatchError('the testnet fix did not apply');
  }
  return { config: fixed, replaced };
}

/**
 * Tells the node to hand its pay line updates to our safety watcher instead of watching by itself
 * (fiber-docs concept/security/watchtower.mdx, "Standalone Watchtower"; FIBER-GUIDE block 9).
 * The two settings go right under `chain: testnet`, in the same section, as on our tested page.
 */
export function addSafetyWatcher(config: string, url: string): string {
  // The url goes inside a quoted YAML string. Refuse anything that could break out of it.
  if (!/^(wss?|https?):\/\/[^\s"'\\]+$/.test(url)) throw new ConfigPatchError('the safety watcher address is not valid');
  if (/disable_built_in_watchtower|standalone_watchtower_rpc_url/.test(config)) {
    throw new ConfigPatchError('safety watcher settings are already present');
  }
  const line = /^(\s*)chain:\s*testnet\s*$/m;
  if (!line.test(config)) throw new ConfigPatchError('could not find where to put the safety watcher settings');
  const out = config.replace(line, `$1chain: testnet\n$1disable_built_in_watchtower: true\n$1standalone_watchtower_rpc_url: "${url}"`);
  if (!out.includes('disable_built_in_watchtower: true') || !out.includes(`standalone_watchtower_rpc_url: "${url}"`)) {
    throw new ConfigPatchError('the safety watcher settings did not apply');
  }
  return out;
}

/**
 * Tells the node not to copy the Fiber network map (fnn's `sync_network_graph: false`, fiber-lib
 * fiber/config.rs; with it off, fiber/network.rs never starts the gossip service).
 *
 * Why: the map is only needed to find a route when SENDING a payment. This wallet never sends one: it only
 * gets paid by our server's wallet over its own pay line, and cashing out closes that line. But with the map
 * on, our server's wallet hands over every channel it knows on testnet, and the node stores all of it in the
 * browser's database. In Safari's engine that storing took up to 99 s at a time (2026-12-13, iPhone 15
 * profile, log line "Actor handle took too long ... SaveActiveSyncMessages elapsed_ms=98881"), and while it
 * runs the node answers nothing. A payment that arrives then goes unanswered, and after about 30 s our
 * server's wallet closes the pay line by force ("is inactive for a time, shutting down it forcefully").
 * Fiber's own non-gossiping nodes use the same setting (fiber-lib config.rs hosted_tenant_config).
 */
export function turnOffNetworkMap(config: string): string {
  if (/sync_network_graph/.test(config)) throw new ConfigPatchError('the network map setting is already present');
  const line = /^(\s*)chain:\s*testnet\s*$/m;
  if (!line.test(config)) throw new ConfigPatchError('could not find where to put the network map setting');
  const out = config.replace(line, `$1chain: testnet\n$1sync_network_graph: false`);
  if (!/^\s*sync_network_graph: false\s*$/m.test(out)) throw new ConfigPatchError('the network map setting did not apply');
  return out;
}

/**
 * The node gives up at start if the safety watcher cannot be reached. Check first, so the worker gets a
 * plain message instead of a wallet that hangs. Resolves true when a WebSocket to the door opens.
 */
export function canReachSafetyWatcher(url: string, timeoutMs = 5000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let socket: WebSocket;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      // The node speaks WebSocket to this address even when it is written as http(s).
      socket = new WebSocket(url.replace(/^http/, 'ws'));
    } catch {
      finish(false);
      return;
    }
    socket.onopen = () => finish(true);
    socket.onerror = () => finish(false);
    socket.onclose = () => finish(false);
  });
}

export async function bootNode(keys: WalletKeys, watchDoorUrl: string | null): Promise<BootedNode> {
  const t0 = performance.now();
  const sdk = await import('@fiber-pay/sdk/browser');
  const { Fiber } = await import('@nervosnetwork/fiber-js');
  const loadMs = Math.round(performance.now() - t0);

  const config: ConfigReport = { authFixApplied: 0, watcherConfigured: false, networkMapOff: false };
  const calls: NodeCallStats = { total: 0, running: 0, maxRunning: 0 };

  // The SDK builds the config text and hands it to this factory's start(). That is the one place where the
  // text can be corrected before the node reads it.
  const wasmFactory: FiberWasmFactory = () => {
    const fiber = new Fiber();
    return {
      start: (rawConfig, ...rest) => {
        const fixed = applyTestnetFix(rawConfig);
        config.authFixApplied = fixed.replaced;
        let text = turnOffNetworkMap(fixed.config);
        config.networkMapOff = true;
        if (watchDoorUrl) {
          text = addSafetyWatcher(text, watchDoorUrl);
          config.watcherConfigured = true;
        }
        return fiber.start(text, ...rest);
      },
      stop: () => fiber.stop(),
      invokeCommand: async (name, args) => {
        calls.total += 1;
        calls.running += 1;
        calls.maxRunning = Math.max(calls.maxRunning, calls.running);
        try {
          return await fiber.invokeCommand(name, args as unknown[] | undefined);
        } finally {
          calls.running -= 1;
        }
      },
    };
  };

  const node = new sdk.FiberBrowserNode({
    wasmFactory,
    network: 'testnet',
    // The SDK wipes its copy of the keys when the node stops, so give it its own copies.
    credential: new sdk.RawKeyCredentialProvider(keys.fiberKey.slice(), keys.ckbKey.slice(), keys.id),
    // No public bootnodes: this wallet only ever talks to our server's wallet.
    nodeConfig: { bootnodes: [], logLevel: 'info', ...udtConfig(SCREEN_COIN) },
  });

  try {
    const t1 = performance.now();
    await node.start();
    const nodeStartMs = Math.round(performance.now() - t1);
    const info = (await node.nodeInfo()) as unknown as RawNodeInfo;
    if (!info || typeof info.pubkey !== 'string' || !info.default_funding_lock_script) {
      throw new Error('the wallet did not report its id');
    }
    const lock = info.default_funding_lock_script;
    const address = sdk.scriptToAddress(lock as Parameters<typeof sdk.scriptToAddress>[0], 'testnet');
    return { node, info: { ...info, pubkey: strip0x(info.pubkey).toLowerCase() }, address, config, calls, timings: { loadMs, nodeStartMs } };
  } catch (error) {
    await node.stop().catch(() => undefined);
    throw error;
  }
}
