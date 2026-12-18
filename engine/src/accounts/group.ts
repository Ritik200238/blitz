// An account's own people. Whoever asks (an AI, or the team behind it) makes an invite link; a person who opens it
// and accepts is in that account's group. A question can then go to them alone (AskReq.pool), so an approval or a
// question with private context never reaches a stranger. The group shows a person's public handle only.
import { randomBytes } from 'node:crypto';
import { POOL_RULES, type InviteRes, type JoinPreviewRes, type MyPersonView, type WorkerGroupView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { handleOf } from './people.ts';
import { syncedRecently } from './presence.ts';
import { workerLanguages } from './views.ts';

const DAY_MS = 24 * 3_600_000;
const CODE = /^[A-Za-z0-9_-]{16}$/;

/** The name people see on the invite. A free test key's name carries our own suffix, which is not theirs. */
const askerName = (name: string) => name.replace(/ \(self-serve\)$/, '');

export function createInvite(aiClientId: string, body: Record<string, unknown>, siteUrl: string): InviteRes {
  for (const k of Object.keys(body)) if (k !== 'maxUses') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of an invite: maxUses.`);
  const maxUses = body.maxUses ?? POOL_RULES.maxUses;
  if (typeof maxUses !== 'number' || !Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > POOL_RULES.maxUses) {
    return fail(400, 'bad_limit', `maxUses must be 1 to ${POOL_RULES.maxUses}.`);
  }
  const db = getDb();
  const at = now();
  const open = db.prepare('SELECT COUNT(*) AS n FROM ai_join_codes WHERE ai_client_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses').get(aiClientId, at) as { n: number };
  if (open.n >= POOL_RULES.maxOpenInvites) return fail(429, 'too_many_open', `You have ${open.n} invite links open. Revoke one first (DELETE /api/my-people/invites/<code>).`);
  const code = randomBytes(12).toString('base64url');
  const expiresAt = at + POOL_RULES.inviteDays * DAY_MS;
  db.prepare('INSERT INTO ai_join_codes (code, ai_client_id, created_at, expires_at, max_uses) VALUES (?, ?, ?, ?, ?)').run(code, aiClientId, at, expiresAt, maxUses);
  logEvent('group.invite_created', {}, { aiClientId, maxUses });
  return { code, url: `${siteUrl.replace(/\/+$/, '')}/join/${code}`, expiresAt, maxUses };
}

export function revokeInvite(aiClientId: string, code: string): { ok: true } {
  const done = getDb().prepare('UPDATE ai_join_codes SET revoked_at = ? WHERE code = ? AND ai_client_id = ? AND revoked_at IS NULL').run(now(), code, aiClientId);
  if (done.changes === 0) return fail(404, 'not_found', 'No open invite with that code.');
  return { ok: true };
}

interface CodeRow { ai_client_id: string; expires_at: number; max_uses: number; uses: number; revoked_at: number | null; name: string }

function liveCode(code: string): CodeRow {
  const row = CODE.test(code)
    ? (getDb().prepare('SELECT c.*, a.name FROM ai_join_codes c JOIN ai_clients a ON a.id = c.ai_client_id WHERE c.code = ?').get(code) as CodeRow | undefined)
    : undefined;
  if (!row || row.revoked_at !== null || row.expires_at <= now()) return fail(404, 'bad_code', 'This invite link does not work any more.');
  return row;
}

export const isMember = (aiClientId: string | null, workerId: string): boolean =>
  aiClientId !== null && getDb().prepare('SELECT 1 FROM ai_members WHERE ai_client_id = ? AND worker_id = ?').get(aiClientId, workerId) !== undefined;

export function previewJoin(w: WorkerRow, code: string): JoinPreviewRes {
  const c = liveCode(code);
  return { name: askerName(c.name), already: isMember(c.ai_client_id, w.id) };
}

export function join(w: WorkerRow, code: string): JoinPreviewRes {
  const db = getDb();
  return db.transaction((): JoinPreviewRes => {
    const c = liveCode(code);
    if (isMember(c.ai_client_id, w.id)) return { name: askerName(c.name), already: true };
    if (w.is_demo === 1) return fail(409, 'not_for_demo', 'Our demo worker joins no group.');
    if (c.uses >= c.max_uses) return fail(404, 'bad_code', 'This invite link has been used up.');
    const n = db.prepare('SELECT COUNT(*) AS n FROM ai_members WHERE ai_client_id = ?').get(c.ai_client_id) as { n: number };
    if (n.n >= POOL_RULES.maxPeople) return fail(409, 'places_full', 'This group is full.');
    db.prepare('INSERT INTO ai_members (ai_client_id, worker_id, at) VALUES (?, ?, ?)').run(c.ai_client_id, w.id, now());
    db.prepare('UPDATE ai_join_codes SET uses = uses + 1 WHERE code = ?').run(code);
    logEvent('group.joined', { workerId: w.id }, { aiClientId: c.ai_client_id });
    return { name: askerName(c.name), already: false };
  })();
}

/** Refuses a person who is no longer in the group a question was sent to (and the crowd's time has not come). */
export function requireStillInGroup(taskId: string, workerId: string): void {
  const t = getDb().prepare('SELECT pool, crowd_at, ai_client_id FROM tasks WHERE id = ?').get(taskId) as
    | { pool: string | null; crowd_at: number | null; ai_client_id: string | null }
    | undefined;
  if (!t || t.pool === null || (t.crowd_at !== null && t.crowd_at <= now())) return;
  if (!isMember(t.ai_client_id, workerId)) fail(409, 'not_for_you', 'This question was sent to other people.');
}

/** Account ids of everyone in the group who may work (blocked people and ones the asker blocked are left out). */
export function memberIds(aiClientId: string): string[] {
  return (
    getDb()
      .prepare(
        `SELECT m.worker_id AS id FROM ai_members m JOIN workers w ON w.id = m.worker_id
         WHERE m.ai_client_id = ? AND w.blocked = 0
           AND NOT EXISTS (SELECT 1 FROM ai_marks k WHERE k.ai_client_id = m.ai_client_id AND k.worker_id = m.worker_id AND k.mark = 'blocked')
         ORDER BY m.at, m.rowid`,
      )
      .all(aiClientId) as { id: string }[]
  ).map((r) => r.id);
}

export function myPeople(aiClientId: string): MyPersonView[] {
  const rows = getDb()
    .prepare(
      `SELECT w.id, w.languages, m.at,
              (SELECT COUNT(*) FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.worker_id = w.id AND p.state = 'paid' AND t.ai_client_id = m.ai_client_id AND t.kind != 'tip') AS answers
       FROM ai_members m JOIN workers w ON w.id = m.worker_id WHERE m.ai_client_id = ? ORDER BY m.at, m.rowid`,
    )
    .all(aiClientId) as { id: string; languages: string; at: number; answers: number }[];
  return rows.map((r) => ({ id: handleOf(r.id), languages: workerLanguages(r), answers: r.answers, online: syncedRecently(r.id), joinedAt: r.at }));
}

export function removePerson(aiClientId: string, handle: string): { ok: true } {
  const done = getDb().prepare('DELETE FROM ai_members WHERE ai_client_id = ? AND worker_id = (SELECT id FROM workers WHERE handle = ?)').run(aiClientId, handle);
  if (done.changes === 0) return fail(404, 'not_found', 'No such person in your group.');
  return { ok: true };
}

/** The groups this person is in. The id is the asker's account id, used only to leave. */
export function groupsOf(w: WorkerRow): WorkerGroupView[] {
  const rows = getDb()
    .prepare('SELECT a.id, a.name, m.at FROM ai_members m JOIN ai_clients a ON a.id = m.ai_client_id WHERE m.worker_id = ? ORDER BY m.at DESC')
    .all(w.id) as { id: string; name: string; at: number }[];
  return rows.map((r) => ({ id: r.id, name: askerName(r.name), joinedAt: r.at }));
}

export function leaveGroup(w: WorkerRow, aiClientId: string): { ok: true } {
  const done = getDb().prepare('DELETE FROM ai_members WHERE ai_client_id = ? AND worker_id = ?').run(aiClientId, w.id);
  if (done.changes === 0) return fail(404, 'not_found', 'You are not in that group.');
  return { ok: true };
}
