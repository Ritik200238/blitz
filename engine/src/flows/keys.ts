// An account's extra API keys: each named, each sharing the account (its balance, limits, webhooks, people), and each
// switched off on its own. For handing one app its own key: if it leaks, revoke that one and nothing else changes.
// Managed with the main key only (session.ts requireMainKey).
import { stopSeriesOfKey } from './repeat.ts';
import { KEY_RULES, type KeysRes, type KeyView, type NewKeyRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId, newToken, sha256Hex } from '../util.ts';
import { shortText } from './jobs.ts';

interface KeyRow { id: string; name: string; created_at: number; last_used_at: number | null; revoked_at: number | null }
const view = (r: KeyRow): KeyView => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at });

export function keysOf(aiClientId: string, thisKey: string | undefined): KeysRes {
  const db = getDb();
  const main = db.prepare('SELECT name, created_at FROM ai_clients WHERE id = ?').get(aiClientId) as { name: string; created_at: number };
  const rows = db.prepare('SELECT id, name, created_at, last_used_at, revoked_at FROM ai_keys WHERE ai_client_id = ? ORDER BY created_at DESC LIMIT 100').all(aiClientId) as KeyRow[];
  return { main: { name: main.name, createdAt: main.created_at }, keys: rows.map(view), thisKey: thisKey ?? 'main' };
}

export function addKey(aiClientId: string, body: Record<string, unknown>): NewKeyRes {
  for (const k of Object.keys(body)) if (k !== 'name') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a key: name.`);
  const name = shortText(body.name, KEY_RULES.nameMaxChars, 'name', 'bad_name', false)!;
  const db = getDb();
  return db.transaction(() => {
    const live = (db.prepare('SELECT COUNT(*) AS n FROM ai_keys WHERE ai_client_id = ? AND revoked_at IS NULL').get(aiClientId) as { n: number }).n;
    if (live >= KEY_RULES.maxLive) return fail(409, 'too_many_keys', `An account has at most ${KEY_RULES.maxLive} extra keys at once. Switch one off first.`);
    const apiKey = `blitz_${newToken()}`;
    const r: KeyRow = { id: newId('k'), name, created_at: now(), last_used_at: null, revoked_at: null };
    db.prepare('INSERT INTO ai_keys (id, ai_client_id, name, key_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(r.id, aiClientId, name, sha256Hex(apiKey), r.created_at);
    logEvent('ai_key.added', {}, { aiClientId, keyId: r.id });
    return { ...view(r), apiKey };
  })();
}

export function revokeKey(aiClientId: string, keyId: string): KeyView {
  const db = getDb();
  const at = now();
  if (db.prepare('UPDATE ai_keys SET revoked_at = ? WHERE id = ? AND ai_client_id = ? AND revoked_at IS NULL').run(at, keyId, aiClientId).changes === 0) {
    fail(404, 'not_found', 'No live extra key with that id on this account.');
  }
  // Jobs that key set to repeat stop with it: a leaked key must not keep posting (and paying) after it is off.
  const stoppedSeries = stopSeriesOfKey(keyId);
  logEvent('ai_key.revoked', {}, { aiClientId, keyId, stoppedSeries });
  return view(db.prepare('SELECT id, name, created_at, last_used_at, revoked_at FROM ai_keys WHERE id = ?').get(keyId) as KeyRow);
}
