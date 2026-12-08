// Settings for the demo AI program and the command line. Everything comes from the environment
// (or ai/.env, which is never committed). Nothing secret is hard-coded or printed.
//
//   BLITZ_ENGINE_URL         where Blitz runs                      default http://127.0.0.1:8460
//   BLITZ_API_KEY            this AI's API key for Blitz           required
//   AI_RPC_URL               the AI's own Fiber node (RPC)         default: ops/nodes/state.json, else http://127.0.0.1:8447
//   AI_RPC_TOKEN             only if the node's RPC needs a token
//   AI_SERVICE_PORT          where the demo AI program listens     default 8450 (always on 127.0.0.1)
//   AI_SERVICE_TOKEN         if set, callers must send it as a Bearer token
//   AI_MAX_PER_PAYMENT_CKB   spending limit, one payment           default per coin, DEFAULT_LIMITS below
//   AI_MAX_PER_HOUR_CKB      spending limit, one hour (with fees)  default per coin, DEFAULT_LIMITS below
//   AI_MAX_FEE_CKB           most one payment may cost in fees     default 0.01
import { isCoinId } from './coin.ts';
import type { CoinId } from './wire.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ckb, DEFAULT_MAX_FEES, type AskHumanConfig } from './index.ts';

const aiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Sized to each coin's prices: one photo answer fits in a payment, an hour is a few dozen quick questions, and
 * even a photo question that ends up paying 5 people fits in an hour.
 */
const DEFAULT_LIMITS: Record<CoinId, { perPayment: string; perHour: string }> = {
  ckb: { perPayment: '3', perHour: '15' },
  rusd: { perPayment: '0.3', perHour: '2' },
  cwbtc: { perPayment: '0.00004', perHour: '0.0002' },
};

/** Tiny .env reader: KEY=VALUE lines, # comments. Real environment variables win. */
function loadDotEnv(file: string, env: NodeJS.ProcessEnv): void {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[1] !== undefined && m[2] !== undefined && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/** The AI node's RPC address as the "nodes" part wrote it down (ops/nodes/state.json), if it is there. */
function rpcUrlFromState(stateFile: string): string | null {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { nodes?: { ai?: { rpcUrl?: unknown } } };
    const url = state.nodes?.ai?.rpcUrl;
    return typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;
  } catch {
    return null;
  }
}

export interface AiConfig {
  blitz: AskHumanConfig;
  port: number;
  /** undefined = no token needed (the port is on 127.0.0.1 only). */
  serviceToken: string | undefined;
  /** Where the settings came from, for the start-up line. No secrets. */
  notes: string[];
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, opts: { dotEnvFile?: string; stateFile?: string } = {}): AiConfig {
  loadDotEnv(opts.dotEnvFile ?? path.join(aiDir, '.env'), env);
  const notes: string[] = [];

  const apiKey = env.BLITZ_API_KEY ?? '';
  if (apiKey === '') {
    throw new ConfigError(
      'BLITZ_API_KEY is not set. Make a key in engine/ with:  npx tsx src/flows/ask.ts new-client "Demo AI" --demo\n' +
        'then put BLITZ_API_KEY=<the key> into ai/.env',
    );
  }

  // How this AI pays. node: its own Fiber node pays each worker (no trust needed). prepaid: Blitz's hub pays
  // the workers from this key's prepaid balance, so no node is needed. Default: node when one is set up
  // (AI_RPC_URL, or ops/nodes/state.json from our own scripts), otherwise prepaid.
  const payWithRaw = (env.AI_PAY_WITH ?? '').trim().toLowerCase();
  if (payWithRaw !== '' && payWithRaw !== 'node' && payWithRaw !== 'prepaid') throw new ConfigError(`AI_PAY_WITH must be node or prepaid (got "${payWithRaw}")`);
  let nodeRpcUrl: string | null = env.AI_RPC_URL || null;
  if (payWithRaw === 'prepaid') {
    nodeRpcUrl = null;
  } else if (nodeRpcUrl === null) {
    const fromState = rpcUrlFromState(opts.stateFile ?? path.resolve(aiDir, '..', 'ops', 'nodes', 'state.json'));
    if (fromState) {
      nodeRpcUrl = fromState;
      notes.push('AI wallet address read from ops/nodes/state.json');
    } else if (payWithRaw === 'node') {
      throw new ConfigError('AI_PAY_WITH=node needs AI_RPC_URL: the RPC address of your own Fiber node.');
    }
  }
  notes.push(nodeRpcUrl === null ? 'paying with: a prepaid balance at Blitz (no node needed)' : 'paying with: this AI\'s own Fiber node');

  // The coin the AI's pay line is in. Amounts below are in whole coins of it (the old *_CKB names still work).
  const coin = env.AI_COIN ?? 'ckb';
  if (!isCoinId(coin)) throw new ConfigError(`AI_COIN must be ckb, rusd or cwbtc (got "${coin}")`);
  const amount = (name: string, fallback: string): number => {
    const raw = env[name] ?? env[`${name}_CKB`] ?? fallback;
    try {
      return ckb(raw);
    } catch {
      throw new ConfigError(`${name} must be an amount like 1 or 0.01 (got "${raw}")`);
    }
  };
  const port = Number(env.AI_SERVICE_PORT ?? '8450');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('AI_SERVICE_PORT must be a port number');

  return {
    blitz: {
      engineUrl: env.BLITZ_ENGINE_URL ?? 'http://127.0.0.1:8460',
      apiKey,
      nodeRpcUrl,
      nodeRpcToken: env.AI_RPC_TOKEN || undefined,
      limit: {
        maxPerPayment: amount('AI_MAX_PER_PAYMENT', DEFAULT_LIMITS[coin].perPayment),
        maxPerWindow: amount('AI_MAX_PER_HOUR', DEFAULT_LIMITS[coin].perHour),
        windowSeconds: 3600,
      },
      maxFee: env.AI_MAX_FEE === undefined && env.AI_MAX_FEE_CKB === undefined ? DEFAULT_MAX_FEES[coin] : amount('AI_MAX_FEE', '0'),
      coin,
    },
    port,
    serviceToken: env.AI_SERVICE_TOKEN || undefined,
    notes,
  };
}
