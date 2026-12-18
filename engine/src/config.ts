// All settings come from the environment (engine/.env, never committed). Nothing secret is hard-coded.
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { MINIMUM_HOURLY_USD } from './contract.ts';

// Tiny .env loader (no dependency): KEY=VALUE lines, # comments. Real env vars win.
function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv(path.resolve(process.cwd(), '.env'));

const schema = z.object({
  PORT: z.coerce.number().default(8460),
  DB_PATH: z.string().default('./data/blitz.sqlite'),
  HUB_RPC_URL: z.string().default('http://127.0.0.1:8427'),
  HUB_PUBKEY: z.string().default(''),
  HUB_WS_ADDR: z.string().default(''),
  WATCH_DOOR_URL: z.string().default(''),
  AI_RPC_URL: z.string().default('http://127.0.0.1:8447'),
  // Where the demo AI's node listens for peers (multiaddr). Its node_info lists no address unless it announces
  // one, so the hub could not redial it after a restart without this. Written by ops/write-env.mjs.
  AI_P2P_ADDR: z.string().default(''),
  DEMO_AI_URL: z.string().default('http://127.0.0.1:8450'),
  CKB_RPC_URL: z.string().default('https://testnet.ckbapp.dev/'),
  FUNDING_PRIVATE_KEY: z.string().default(''),
  ADMIN_PASSWORD: z.string().default(''),
  // Shared with the screens' proxy (app/src/proxy.ts). Only a request carrying it may tell us the caller's address.
  ENGINE_PROXY_SECRET: z.string().default(''),
  // The coin every task is paid in (contract.ts COINS). 'rusd' = test dollars; 'ckb' is the fallback.
  PAY_COIN: z.enum(['ckb', 'rusd', 'cwbtc']).default('ckb'),
  // CKB a new worker gets. A CKB pay line needs 100 CKB of theirs (163 works, 101 fails: FIBER-GUIDE block 4).
  // A token pay line needs 185 CKB from each side (spike/token-test, 8 Dec), so 250 is the start for tokens.
  // NOT VERIFIED that 250 is enough for a token pay line in the browser wallet.
  // An empty value means "not set" (use the default), never 0.
  START_COINS_CKB: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().optional()),
  // A CKB pay line our server opens for a worker (tested 200-300 CKB, FIBER-GUIDE block 5).
  WORKER_CHANNEL_CKB: z.coerce.number().default(250),
  // A token pay line: how much of the pay coin our server puts in (whole coins). 1 RUSD = 20-33 tasks.
  WORKER_CHANNEL_COINS: z.coerce.number().default(1),
  MAX_NEW_WORKERS_PER_DAY: z.coerce.number().default(40),
  /** New wallets from one address that get starting coins in a day (0: no such limit). */
  COINS_PER_ADDRESS_PER_DAY: z.coerce.number().int().min(0).default(5),
  /** Right answers to hidden checks before a new person is sent coins (0: right after the test). For real money. */
  COINS_AFTER_CHECKS: z.coerce.number().int().min(0).default(0),
  // New wallets one judge code may set up in a day, so a leaked code cannot empty the starting coins.
  MAX_JUDGE_WORKERS_PER_DAY: z.coerce.number().default(20),
  // Free test keys for outside AI builders (POST /api/ai-keys, flows/self-serve-key.ts). "0" or "false" turns it off.
  SELF_SERVE_KEYS: z.preprocess((v) => (v === undefined || v === '' ? true : !['0', 'false', 'off'].includes(String(v).toLowerCase())), z.boolean()),
  SELF_SERVE_QUESTIONS: z.coerce.number().default(30), // each key starts with this many yes/no questions' worth
  SELF_SERVE_KEYS_PER_PERSON_PER_DAY: z.coerce.number().default(5),
  MAX_SELF_SERVE_KEYS_PER_DAY: z.coerce.number().default(200),
  // Dollars per CKB, only to show CKB amounts in dollars. A real market price, not a made-up rate:
  // about $0.0009 (Bitget, Crypto.com, The Block; mid-2026 snapshots, checked 8 Dec 2026). Update it.
  USD_PER_CKB: z.coerce.number().default(0.0009),
  MINIMUM_HOURLY_USD: z.coerce.number().default(MINIMUM_HOURLY_USD), // Prolific's minimum; the home page states the contract's number
  // Our fee on top of what a person is paid, in percent (flows/fee.ts). 0: no fee.
  FEE_PERCENT: z.coerce.number().min(0).max(30).default(0),
  // Written work and chat (flows/work.ts): free text from people to an AI. Off until the owner decides, because
  // the rest of Blitz keeps every answer as data (no text box anywhere). 'on' switches it on.
  TEXT_TASKS: z.enum(['on', 'off']).default('on'),
  /** The address people open this site at: invite links and alerts point here. */
  SITE_URL: z.string().url().default('http://localhost:3000'),
  /** A Telegram bot for alerts: its token and its @name (without the @). Both empty: no Telegram. */
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_BOT_NAME: z.string().default(''),
  /** Switches on "describe what you need" on the ask page (flows/draft.ts). Each use is billed to this key. */
  ANTHROPIC_API_KEY: z.string().default(''),
  // '0' turns the background ticker off (tests set this).
  TICKER: z.string().default('1'),
});

/** Least starting CKB for a token pay line: 185 CKB locked on each side (spike/token-test) plus fees. */
export const TOKEN_START_MIN_CKB = 200;

export type Config = z.infer<typeof schema>; // START_COINS_CKB is always set in `config` below
const parsed = schema.parse(process.env);
export const config = {
  ...parsed,
  START_COINS_CKB: parsed.START_COINS_CKB ?? (parsed.PAY_COIN === 'ckb' ? 163 : 250),
  /** FEE_PERCENT in Fiber's unit for a forwarding fee: millionths of the amount. */
  feeMillionths: Math.round(parsed.FEE_PERCENT * 10_000),
  /** Written tasks and chat allowed (TEXT_TASKS=on). Tests switch it with setTextTasksForTests. */
  textTasks: parsed.TEXT_TASKS === 'on',
};
// A worker's wallet with too little CKB cannot join a token pay line, and nothing on screen would say why.
if (config.PAY_COIN !== 'ckb' && config.START_COINS_CKB < TOKEN_START_MIN_CKB) {
  throw new Error(
    `START_COINS_CKB=${config.START_COINS_CKB} is too little for a ${config.PAY_COIN} pay line: a worker's wallet needs at least ` +
      `${TOKEN_START_MIN_CKB} CKB (185 locked in the pay line, plus fees). Remove the line from engine/.env to use 250.`,
  );
}
export type LiveConfig = typeof config;
