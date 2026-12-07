// Who is calling. Workers and AIs send `Authorization: Bearer <token>`; we store only the token's hash.
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';
import { getDb, now } from './db.ts';
import { sha256Hex } from './util.ts';

export interface WorkerRow {
  id: string; pubkey: string; address: string; lock_script: string; device_id: string; ip_hash: string | null;
  session_hash: string; is_demo: number; judge_code: string | null;
  test_state: string; test_attempts: number;
  coins_state: string; coins_tx: string | null; coins_denied_reason: string | null; coins_sent_at: number | null;
  channel_state: string; channel_id: string | null; channel_outpoint: string | null; channel_attempts: number;
  channel_error: string | null; channel_opened_at: number | null; channel_ready_at: number | null;
  blocked: number; blocked_reason: string | null; golden_seen: number; golden_correct: number;
  hub_connected: number; created_at: number; last_seen_at: number | null;
}
export interface AiClientRow { id: string; name: string; api_key_hash: string; is_demo: number; created_at: number }

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429 | 503, error: string, message: string): never => {
  throw new HTTPException(status, { res: Response.json({ error, message }, { status }) });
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
  const row = getDb().prepare('SELECT * FROM ai_clients WHERE api_key_hash = ?').get(sha256Hex(key)) as AiClientRow | undefined;
  if (!row) fail(401, 'bad_api_key', 'Unknown API key.');
  return row!;
}

export function requireAdmin(c: Context): void {
  const given = Buffer.from(bearer(c));
  const want = Buffer.from(config.ADMIN_PASSWORD);
  if (!config.ADMIN_PASSWORD || given.length !== want.length || !timingSafeEqual(given, want)) fail(401, 'not_admin', 'Wrong admin password.');
}

export const isPaused = () => (getDb().prepare("SELECT value FROM settings WHERE key = 'paused'").get() as { value: string } | undefined)?.value === '1';
