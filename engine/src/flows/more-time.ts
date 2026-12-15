// "Ask for more time": a person on a fixed-pay job whose time to send is running out asks the AI for more minutes,
// with a short note (their words: information only). The AI approves (their deadline moves by that much) or
// declines. Approving after their time already ran out is refused: the place may have gone to someone else.
//
// The deadline is started_at + the job's held time, everywhere in the code. So an approval moves started_at
// forward and adds the same to extended_ms; the time they worked is still counted from their real start.
import { JOB_RULES, type InboxRes, type MoreTimeView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newId } from '../util.ts';
import { jobOf } from '../accounts/job-spec.ts';
import { handleOf } from '../accounts/people.ts';
import { claimMs } from '../accounts/tasks.ts';
import type { TaskRow } from '../accounts/views.ts';
import { emitEvent } from './events-feed.ts';
import { shortText } from './jobs.ts';
import { requireTextTasks } from './work.ts';

interface AskRow { id: string; task_id: string; worker_id: string; answer_id: string; minutes: number; note: string | null; state: MoreTimeView['state']; at: number }

export const moreTimeView = (r: AskRow): MoreTimeView => ({
  askId: r.id,
  person: handleOf(r.worker_id),
  minutes: r.minutes,
  note: r.note,
  untrusted: true,
  state: r.state,
  at: r.at,
});

/** The person asks. Only on a fixed-pay job they are writing, before their time runs out, one ask at a time. */
export function askMoreTime(w: WorkerRow, taskId: string, body: Record<string, unknown>): MoreTimeView {
  requireTextTasks();
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  const job = task ? jobOf(task) : null;
  if (!task || !job || task.ai_client_id === null) return fail(404, 'no_task', 'That job is not one you can ask more time on.');
  if (job.pay?.type === 'hourly') return fail(409, 'is_hourly', 'A shift lasts its hours; check in as you go.');
  // A first draft only: a rewrite the AI asked for has its own time (flows/work.ts rewriteStillOpen).
  const a = db.prepare("SELECT id, started_at FROM answers WHERE task_id = ? AND worker_id = ? AND check_state = 'started' AND COALESCE(check_reason, '') != 'redo'").get(taskId, w.id) as { id: string; started_at: number } | undefined;
  const at = now();
  if (!a || at >= a.started_at + claimMs(task)) return fail(409, 'not_writing', 'You can ask for more time only while you are working on this job and your time has not run out.');
  const { maxMinutes, maxAsks, noteMaxChars } = JOB_RULES.moreTime;
  const minutes = body.minutes;
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes < 5 || minutes > maxMinutes) return fail(400, 'bad_minutes', `minutes must be 5 to ${maxMinutes}.`);
  const note = shortText(body.note, noteMaxChars, 'Your note', 'bad_note', true) ?? null;
  return db.transaction(() => {
    const asks = db.prepare('SELECT state FROM time_asks WHERE answer_id = ?').all(a.id) as { state: string }[];
    if (asks.some((x) => x.state === 'waiting')) return fail(409, 'already_asked', 'You already asked: the AI has not answered yet.');
    if (asks.length >= maxAsks) return fail(409, 'too_many_asks', `You can ask for more time ${maxAsks} times on one job.`);
    const row: AskRow = { id: newId('mt'), task_id: taskId, worker_id: w.id, answer_id: a.id, minutes, note, state: 'waiting', at };
    db.prepare('INSERT INTO time_asks (id, task_id, worker_id, answer_id, minutes, note, state, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.task_id, row.worker_id, row.answer_id, row.minutes, row.note, row.state, row.at);
    emitEvent(task.ai_client_id!, 'job.more_time', taskId);
    logEvent('job.more_time_asked', { workerId: w.id, taskId }, { minutes });
    return moreTimeView(row);
  })();
}

/** The AI decides. Approve moves the person's deadline by the minutes they asked for. */
export function decideMoreTime(aiClientId: string, taskId: string, askId: string, body: Record<string, unknown>): MoreTimeView & { sendBy: number | null } {
  requireTextTasks();
  if (body.decision !== 'approve' && body.decision !== 'decline') return fail(400, 'bad_decision', 'decision must be approve or decline.');
  const db = getDb();
  return db.transaction(() => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND ai_client_id = ?').get(taskId, aiClientId) as TaskRow | undefined;
    const r = task ? (db.prepare("SELECT * FROM time_asks WHERE id = ? AND task_id = ? AND state = 'waiting'").get(askId, taskId) as AskRow | undefined) : undefined;
    if (!task || !r) return fail(404, 'not_found', 'No waiting ask for more time with that id.');
    const at = now();
    let sendBy: number | null = null;
    if (body.decision === 'approve') {
      const a = db.prepare("SELECT started_at FROM answers WHERE id = ? AND check_state = 'started'").get(r.answer_id) as { started_at: number } | undefined;
      if (!a) return fail(409, 'not_writing', 'They already sent their work, or stopped.');
      if (at >= a.started_at + claimMs(task)) return fail(409, 'too_late', 'Their time ran out before you answered, so the place may have gone to someone else. They can start again if it is still open.');
      const ms = r.minutes * 60_000;
      db.prepare('UPDATE answers SET started_at = started_at + ?, extended_ms = extended_ms + ? WHERE id = ?').run(ms, ms, r.answer_id);
      sendBy = a.started_at + ms + claimMs(task);
    }
    const state = body.decision === 'approve' ? 'approved' : 'declined';
    db.prepare('UPDATE time_asks SET state = ?, decided_at = ? WHERE id = ?').run(state, at, askId);
    logEvent(`job.more_time_${state}`, { workerId: r.worker_id, taskId }, { minutes: r.minutes });
    return { ...moreTimeView({ ...r, state }), sendBy };
  })();
}

/** A job's asks, newest first (for GET /api/ask/:id/work). */
export const moreTimeOf = (taskId: string): MoreTimeView[] =>
  (getDb().prepare('SELECT * FROM time_asks WHERE task_id = ? ORDER BY at DESC LIMIT 100').all(taskId) as AskRow[]).map(moreTimeView);

/** The person's latest ask on one piece, or null. */
export function latestAsk(answerId: string): MoreTimeView | null {
  const r = getDb().prepare('SELECT * FROM time_asks WHERE answer_id = ? ORDER BY at DESC LIMIT 1').get(answerId) as AskRow | undefined;
  return r ? moreTimeView(r) : null;
}

/** Asks waiting on this AI, for the inbox; the person's current deadline is the time to decide by. */
export function waitingAsks(aiClientId: string): InboxRes['moreTime'] {
  const rows = getDb()
    .prepare(
      `SELECT m.*, a.started_at, t.claim_ms, t.photo, t.answer_type FROM time_asks m JOIN tasks t ON t.id = m.task_id JOIN answers a ON a.id = m.answer_id
       WHERE t.ai_client_id = ? AND m.state = 'waiting' AND a.check_state = 'started' ORDER BY m.at LIMIT 100`,
    )
    .all(aiClientId) as (AskRow & { started_at: number; claim_ms: number | null; photo: number; answer_type: string })[];
  return rows
    .map((r) => ({ taskId: r.task_id, askId: r.id, person: handleOf(r.worker_id), minutes: r.minutes, sendBy: r.started_at + claimMs(r), at: r.at }))
    .filter((x) => x.sendBy > now());
}
