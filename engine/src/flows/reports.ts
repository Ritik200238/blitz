// A person reports a task that should not be asked. An asker's task leaves their list at once; after REPORTS_TO_HIDE different
// people it is hidden from everyone who has not started it, until our team looks (admin: restore it, or end it).
import { REPORT_REASON_MAX_CHARS, REPORTS_TO_HIDE } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { shortText } from './jobs.ts';
import { isInvitedOrOpen } from '../accounts/tasks.ts';
import { deleteImages, imagesOfTask } from './images.ts';

const DAY_MS = 24 * 3_600_000;
/** One person cannot empty the list by reporting everything. */
const REPORTS_PER_DAY = 20;

export function reportTask(w: WorkerRow, taskId: string, body: Record<string, unknown>): { ok: true } {
  for (const k of Object.keys(body)) if (k !== 'reason') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a report: reason.`);
  const reason = shortText(body.reason, REPORT_REASON_MAX_CHARS, 'reason', 'bad_reason', false)!;
  const db = getDb();
  db.transaction(() => {
    // Our hidden checks answer exactly as any task does: a different reply would say which tasks are checks.
    const t = db.prepare("SELECT id, kind FROM tasks WHERE id = ? AND kind IN ('ai', 'platform', 'golden')").get(taskId) as { id: string; kind: string } | undefined;
    // Only a task you were shown: nobody can hide a group's private question from outside it.
    const had = db.prepare('SELECT 1 FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, w.id) !== undefined;
    // A second report of the same task answers like a task that is gone, whatever kind it was: an asker's task has
    // left the list by then, and a hidden check must not behave differently.
    const again = db.prepare('SELECT 1 FROM task_reports WHERE task_id = ? AND worker_id = ?').get(taskId, w.id) !== undefined;
    if (!t || again || (!had && !isInvitedOrOpen(taskId, w.id))) return fail(404, 'no_task', 'That task does not exist.');
    const mine = db.prepare('SELECT COUNT(*) AS n FROM task_reports WHERE worker_id = ? AND at > ?').get(w.id, now() - DAY_MS) as { n: number };
    if (mine.n >= REPORTS_PER_DAY) return fail(429, 'too_many_reports', 'That is a lot of reports for one day. We read every one.');
    db.prepare('INSERT OR IGNORE INTO task_reports (task_id, worker_id, reason, at) VALUES (?, ?, ?, ?)').run(taskId, w.id, reason, now());
    const all = db.prepare('SELECT COUNT(*) AS n FROM task_reports WHERE task_id = ?').get(taskId) as { n: number };
    logEvent('task.reported', { workerId: w.id, taskId }, { reports: all.n });
    if (t.kind === 'ai' && all.n >= REPORTS_TO_HIDE && db.prepare('UPDATE tasks SET hidden = 1 WHERE id = ? AND hidden = 0').run(taskId).changes === 1) {
      logEvent('task.hidden', { taskId }, { reports: all.n });
    }
  })();
  return { ok: true };
}

export interface ReportedTask { taskId: string; question: string; /** Picture ids: open at /api/images/:id. */ images: string[]; reports: number; reasons: string[]; hidden: boolean; state: string; at: number }

export function reportedTasks(): ReportedTask[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.id, t.question, t.hidden, t.state, COUNT(*) AS n, MAX(r.at) AS at FROM task_reports r JOIN tasks t ON t.id = r.task_id
       GROUP BY t.id ORDER BY at DESC LIMIT 200`,
    )
    .all() as { id: string; question: string; hidden: number; state: string; n: number; at: number }[];
  const reasons = db.prepare('SELECT reason FROM task_reports WHERE task_id = ? ORDER BY at LIMIT 10');
  return rows.map((r) => ({
    taskId: r.id,
    question: r.question,
    images: imagesOfTask(r.id),
    reports: r.n,
    reasons: (reasons.all(r.id) as { reason: string }[]).map((x) => x.reason),
    hidden: r.hidden === 1,
    state: r.state,
    at: r.at,
  }));
}

/** Our team's decision: remove hides it for good (no new person can see or start it); restore clears its reports. */
export function decideReported(taskId: string, decision: 'remove' | 'restore'): { ok: true } {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM task_reports WHERE task_id = ?').get(taskId)) return fail(404, 'not_found', 'Nobody reported that task.');
  db.transaction(() => {
    db.prepare('UPDATE tasks SET hidden = ? WHERE id = ?').run(decision === 'remove' ? 1 : 0, taskId);
    if (decision === 'remove') deleteImages(imagesOfTask(taskId));
    if (decision === 'restore') db.prepare('DELETE FROM task_reports WHERE task_id = ?').run(taskId);
    logEvent('task.report_decided', { taskId }, { decision });
  })();
  return { ok: true };
}
