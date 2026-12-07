// All settings come from the environment (engine/.env, never committed). Nothing secret is hard-coded.
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';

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
  START_COINS_CKB: z.coerce.number().default(163), // tested: 163 works, 101 fails (FIBER-GUIDE block 4)
  WORKER_CHANNEL_CKB: z.coerce.number().default(250), // tested range 200-300 (FIBER-GUIDE block 5)
  MAX_NEW_WORKERS_PER_DAY: z.coerce.number().default(40),
  DEMO_USD_PER_CKB: z.coerce.number().default(0.1),
  MINIMUM_HOURLY_USD: z.coerce.number().default(8), // Prolific's minimum
  // '0' turns the background ticker off (tests set this).
  TICKER: z.string().default('1'),
});

export type Config = z.infer<typeof schema>;
export const config: Config = schema.parse(process.env);
