// Where the three wallets (Fiber nodes) answer, and read-only clients for each.
// Only makes read clients (hub-read.ts): nothing built on this file can pay or open a pay line.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { makeReadClient, type ReadClient, type RpcNodeInfo } from './hub-read.ts';

/** Fixed by docs/ARCHITECTURE.md: the watch node's control port. */
export const DEFAULT_WATCH_RPC_URL = 'http://127.0.0.1:8437';

const isLocalHttpUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\/[^\s]+$/.test(v);

/**
 * The nodes builder writes non-secret facts to ops/nodes/state.json. We only look for the watch node's
 * RPC address in it and accept a few spellings, because that file is owned by another part.
 */
export function watchUrlFromStateFile(file: string): string | null {
  let state: unknown;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // no file yet, or half-written: fall back to the default port
  }
  if (typeof state !== 'object' || state === null) return null;
  const root = state as Record<string, unknown>;
  const nodes = (typeof root.nodes === 'object' && root.nodes !== null ? root.nodes : root) as Record<string, unknown>;
  const watch = nodes.watch;
  if (typeof watch === 'object' && watch !== null) {
    const w = watch as Record<string, unknown>;
    for (const key of ['rpcUrl', 'rpc_url', 'rpc', 'url']) if (isLocalHttpUrl(w[key])) return w[key] as string;
    const port = w.rpcPort ?? w.rpc_port;
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536) return `http://127.0.0.1:${port}`;
  }
  for (const key of ['watchRpcUrl', 'WATCH_RPC_URL']) if (isLocalHttpUrl(root[key])) return root[key] as string;
  return null;
}

/** Order: WATCH_RPC_URL in the environment, then ops/nodes/state.json, then the fixed port. */
export function watchRpcUrl(): string {
  const fromEnv = process.env.WATCH_RPC_URL;
  if (isLocalHttpUrl(fromEnv)) return fromEnv;
  // The engine runs from engine/, the ops folder is next to it.
  const stateFile = process.env.OPS_STATE_FILE || path.resolve(process.cwd(), '..', 'ops', 'nodes', 'state.json');
  return watchUrlFromStateFile(stateFile) ?? DEFAULT_WATCH_RPC_URL;
}

/**
 * Optional read-only access tokens (Biscuit). When the nodes are started with an access key, set these to
 * tokens that carry only read rights; then even a bug here could not move money, because the wallet itself
 * would refuse. NOT switched on today: see the note at the bottom of this file.
 */
const token = (name: string) => process.env[name]?.trim() || undefined;

export const serverWallet = (): ReadClient => makeReadClient(config.HUB_RPC_URL, { token: token('HUB_READ_TOKEN') });
export const watcherWallet = (): ReadClient => makeReadClient(watchRpcUrl(), { token: token('WATCH_READ_TOKEN') });
export const demoAiWallet = (): ReadClient => makeReadClient(config.AI_RPC_URL, { token: token('AI_READ_TOKEN'), timeoutMs: 1500 });

// The demo AI's wallet id almost never changes, and its node may be busy: ask at most once a minute.
let demoAiCache: { at: number; pubkey: string | null } | null = null;
export async function demoAiWalletId(nowMs: number = Date.now()): Promise<string | null> {
  if (demoAiCache && nowMs - demoAiCache.at < 60_000) return demoAiCache.pubkey;
  let pubkey: string | null = null;
  try {
    const info: RpcNodeInfo = await demoAiWallet().nodeInfo();
    pubkey = typeof info.pubkey === 'string' ? info.pubkey.replace(/^0x/i, '').toLowerCase() : null;
  } catch {
    pubkey = null; // not reachable: its pay line is then shown as "other wallet", never guessed
  }
  demoAiCache = { at: nowMs, pubkey };
  return pubkey;
}
export function clearNodeCachesForTests(): void {
  demoAiCache = null;
}

// ---------------------------------------------------------------------------------------------
// STRETCH, NOT DONE: read-only enforced by the wallet itself (Biscuit), as tested in
// spike/ai-test/t4_biscuit.mjs and described in reference/repos/fiber/docs/biscuit-auth.md.
//
// What is done here: this client already sends `Authorization: Bearer <token>` when HUB_READ_TOKEN /
// WATCH_READ_TOKEN / AI_READ_TOKEN are set, and it only ever calls node_info, list_channels and
// list_peers, which need read("node"), read("channels") and read("peers").
//
// What is still needed (owned by the "nodes" and "money" builders, so not changed from here):
//  1. Make an Ed25519 key pair once (`new KeyPair()` from @biscuit-auth/biscuit-wasm 0.6.0, or `biscuit keypair`).
//     Keep the private key out of git (ops/.env).
//  2. Hub config.yml, under `rpc:`: `biscuit_public_key: "ed25519/<public key>"`, then restart the hub.
//     From then on EVERY call to the hub needs a token, so:
//  3. The engine's paying client (engine/src/fiber/**) needs its own full token, e.g.
//     read+write "channels", "payments", "invoices", "peers", read "node", and must send it as Bearer.
//  4. Mint the Inside view's token with only:
//        read("node"); read("channels"); read("peers"); read("graph");
//        check if time($t), $t <= <expiry date>;
//     and put it in engine/.env as HUB_READ_TOKEN (same idea for the watch and AI nodes).
//  5. Add @biscuit-auth/biscuit-wasm to a package.json if tokens are to be minted from this repo.
// Verified so far: only the spike test (t4) against a throwaway node. NOT VERIFIED against the real hub.
// ---------------------------------------------------------------------------------------------
