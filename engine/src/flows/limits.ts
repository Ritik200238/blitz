// An AI key's own spending limits: the most one question or job may cost, and the most everything it posts (and
// tips) in 24 hours may cost. Set by the key's owner (PUT /api/limits); checked where money is committed: posting
// (flows/ask.ts), adding places to a job (flows/job-life.ts editJob) and tipping (flows/tips.ts). A runaway agent
// loop stops at the limit instead of draining the balance.
import type { LimitsView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { questionHold } from './prepaid.ts';

const DAY_MS = 24 * 3_600_000;

interface LimitRow { limit_per_task: number | null; limit_per_day: number | null }
const limitsRow = (aiClientId: string): LimitRow =>
  (getDb().prepare('SELECT limit_per_task, limit_per_day FROM ai_clients WHERE id = ?').get(aiClientId) as LimitRow | undefined) ?? { limit_per_task: null, limit_per_day: null };

/**
 * What the key committed in the last 24 hours: the most each question or job posted since could cost (what it holds
 * now, so a cancelled one counts only what it paid), and every tip. Job extras are paid from their job's hold.
 */
export function usedToday(aiClientId: string): number {
  const db = getDb();
  const since = now() - DAY_MS;
  const posted = db
    .prepare(
      `SELECT t.price + t.fee AS price, t.workers_needed, t.max_workers, t.answer_type, t.hold_total, t.state,
              COALESCE((SELECT SUM(p.amount + x.fee) FROM payments p JOIN tasks x ON x.id = p.task_id WHERE x.id = t.id OR x.parent_task_id = t.id), 0) AS paid
       FROM tasks t WHERE t.ai_client_id = ? AND t.kind = 'ai' AND t.created_at > ?`,
    )
    .all(aiClientId, since) as { price: number; workers_needed: number; max_workers: number | null; answer_type: string; hold_total: number | null; state: string; paid: number }[];
  const tips = db
    .prepare("SELECT COALESCE(SUM(price + fee), 0) AS n FROM tasks WHERE ai_client_id = ? AND kind = 'tip' AND parent_task_id IS NULL AND created_at > ?")
    .get(aiClientId, since) as { n: number };
  return tips.n + posted.reduce((sum, t) => {
    const most = t.hold_total ?? questionHold(t.price, t.workers_needed, t.max_workers, t.answer_type);
    // Running: all it may still pay. Ended: what it paid, never more than it could.
    return sum + (t.state === 'open' || t.state === 'answered' ? most : Math.min(most, t.paid));
  }, 0);
}

export function limitsOf(aiClientId: string): LimitsView {
  const r = limitsRow(aiClientId);
  return { perTask: r.limit_per_task, perDay: r.limit_per_day, usedToday: usedToday(aiClientId) };
}

function checkLimit(raw: unknown, name: string): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) return fail(400, 'bad_limit', `${name} must be a whole number of units, at least 1, or null for no limit.`);
  return raw;
}

export function setLimits(aiClientId: string, body: Record<string, unknown>): LimitsView {
  for (const k of Object.keys(body)) if (k !== 'perTask' && k !== 'perDay') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not a limit: perTask or perDay.`);
  const perTask = checkLimit(body.perTask, 'perTask');
  const perDay = checkLimit(body.perDay, 'perDay');
  const db = getDb();
  if (perTask !== undefined) db.prepare('UPDATE ai_clients SET limit_per_task = ? WHERE id = ?').run(perTask, aiClientId);
  if (perDay !== undefined) db.prepare('UPDATE ai_clients SET limit_per_day = ? WHERE id = ?').run(perDay, aiClientId);
  logEvent('limits.set', {}, { aiClientId, perTask, perDay });
  return limitsOf(aiClientId);
}

/**
 * Refuses money over the key's limits. `task`: the most this one question or job will cost in all, when it is one
 * (null for a tip). `more`: what this step adds to the last 24 hours. Call inside the transaction that commits it.
 */
export function requireWithinLimits(aiClientId: string, task: number | null, more: number): void {
  const r = limitsRow(aiClientId);
  if (task !== null && r.limit_per_task !== null && task > r.limit_per_task) {
    fail(402, 'over_task_limit', `This can cost up to ${task} units, over your own limit of ${r.limit_per_task} for one question or job. Change it with PUT /api/limits.`);
  }
  if (r.limit_per_day !== null) {
    const used = usedToday(aiClientId);
    if (used + more > r.limit_per_day) {
      fail(402, 'over_day_limit', `This adds up to ${more} units to the ${used} you committed in the last 24 hours, over your own limit of ${r.limit_per_day}. Change it with PUT /api/limits.`);
    }
  }
}
