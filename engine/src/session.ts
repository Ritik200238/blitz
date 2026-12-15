// Who is calling. Workers and AIs send `Authorization: Bearer <token>`; we store only the token's hash.
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { HTTPException } from 'hono/http-exception';
import { timingSafeEqual } from 'node:crypto';
import { apiError } from './contract.ts';
import { config } from './config.ts';
import { getDb, now } from './db.ts';
import { FailureLimiter, sha256Hex } from './util.ts';

export interface WorkerRow {
  id: string; pubkey: string; address: string; lock_script: string; device_id: string; ip_hash: string | null;
  session_hash: string; languages: string; is_demo: number; judge_code: string | null; invite_code: string | null; invited_by: string | null;
  test_state: string; test_attempts: number;
  coins_state: string; coins_tx: string | null; coins_denied_reason: string | null; coins_sent_at: number | null;
  channel_state: string; channel_id: string | null; channel_outpoint: string | null; channel_attempts: number;
  channel_error: string | null; channel_opened_at: number | null; channel_ready_at: number | null;
  blocked: number; blocked_reason: string | null; golden_seen: number; golden_correct: number;
  hub_connected: number; created_at: number; last_seen_at: number | null;
  handle?: string | null; listed?: number;
}
export interface AiClientRow {
  id: string; name: string; api_key_hash: string; is_demo: number; created_at: number;
  /** Set when the call came with one of the account's extra keys (flows/keys.ts), not its main key. */
  key_id?: string;
}

export const fail = (status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 422 | 429 | 503, error: string, message: string): never => {
  throw new HTTPException(status, { res: Response.json(apiError(status, error, message), { status }) });
};

const bearer = (c: Context) => {
  const h = c.req.header('authorization') ?? '';
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
};

export function requireWorker(c: Context): WorkerRow {
  const token = bearer(c);
  if (!token) fail(401, 'no_session', 'Please start again.');
  const row = getDb().prepare('SELECT * FROM workers WHERE session_hash = ?').get(sha256Hex(token)) as WorkerRow | undefined;
  if (!row) fail(401, 'bad_session', 'Please start again.');
  getDb().prepare('UPDATE workers SET last_seen_at = ? WHERE id = ?').run(now(), row!.id);
  return row!;
}

export function requireAiClient(c: Context): AiClientRow {
  const key = bearer(c);
  if (!key) fail(401, 'no_api_key', 'Send your API key as a Bearer token.');
  const hash = sha256Hex(key);
  const db = getDb();
  const row = db.prepare('SELECT * FROM ai_clients WHERE api_key_hash = ?').get(hash) as AiClientRow | undefined;
  if (row) return row;
  // One of the account's extra keys: same account and balance, and it can be switched off on its own.
  const extra = db.prepare('SELECT id, ai_client_id, last_used_at FROM ai_keys WHERE key_hash = ? AND revoked_at IS NULL').get(hash) as
    | { id: string; ai_client_id: string; last_used_at: number | null }
    | undefined;
  if (!extra) return fail(401, 'bad_api_key', 'Unknown API key.');
  const at = now();
  if (extra.last_used_at === null || at - extra.last_used_at > 60_000) db.prepare('UPDATE ai_keys SET last_used_at = ? WHERE id = ?').run(at, extra.id);
  const owner = db.prepare('SELECT * FROM ai_clients WHERE id = ?').get(extra.ai_client_id) as AiClientRow;
  return { ...owner, key_id: extra.id };
}

/** For what changes the account itself (keys, limits, webhooks): only its main key may, so a key handed to one app
 *  cannot raise the limits or lock the owner out. */
export function requireMainKey(c: Context): AiClientRow {
  const client = requireAiClient(c);
  if (client.key_id) fail(403, 'main_key_only', "Only the account's main key can change this. This key can ask, review and pay.");
  return client;
}

export const CLIENT_IP_HEADER = 'x-blitz-client-ip';
export const PROXY_SECRET_HEADER = 'x-blitz-proxy-secret';

const sameSecret = (given: string, want: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * The caller's address, for rate limits. X-Forwarded-For cannot be used: the screens' proxy passes on
 * whatever the caller wrote there. Our proxy (app/src/proxy.ts) instead sets CLIENT_IP_HEADER from the
 * real request and proves it is the one talking with the shared ENGINE_PROXY_SECRET. Without that proof
 * we use the address of the connection itself.
 */
export function clientIp(c: Context): string {
  const secret = config.ENGINE_PROXY_SECRET;
  const ip = c.req.header(CLIENT_IP_HEADER)?.trim();
  if (secret && ip && sameSecret(c.req.header(PROXY_SECRET_HEADER) ?? '', secret)) return ip.slice(0, 64);
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown'; // no socket (tests call the app directly)
  }
}

/** Wrong admin passwords per address. Over the limit, even the right password waits: it slows guessing down. */
export const adminFailures = new FailureLimiter(10, 60_000);

export function requireAdmin(c: Context): void {
  const ip = clientIp(c);
  if (adminFailures.blocked(ip)) fail(429, 'slow_down', 'Too many wrong passwords. Wait a minute and try again.');
  const given = Buffer.from(bearer(c));
  const want = Buffer.from(config.ADMIN_PASSWORD);
  if (!config.ADMIN_PASSWORD || given.length !== want.length || !timingSafeEqual(given, want)) {
    adminFailures.note(ip);
    fail(401, 'not_admin', 'Wrong admin password.');
  }
}

export const isPaused = () => (getDb().prepare("SELECT value FROM settings WHERE key = 'paused'").get() as { value: string } | undefined)?.value === '1';
