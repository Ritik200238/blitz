// The worker's task list, starting a task, and answering it.
// The rules themselves are pure functions in ../checks; this file loads rows, applies a rule,
// and stores the outcome in one transaction (better-sqlite3 is synchronous, so nothing can slip in between).
import type { AnswerRes, AnswerValue, CheckResult, StartRes, TasksRes } from '../contract.ts';
import { decideAgreement, hasFreeSlot } from '../checks/agreement.ts';
import { gradeHiddenCheck, sameAnswer } from '../checks/hidden.ts';
import { mixTaskList } from '../checks/mix.ts';
import { validateAnswer } from '../checks/validate.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, isPaused, type WorkerRow } from '../session.ts';
import { newId, parseJson } from '../util.ts';
import { createPayment } from './pay.ts';
import { invoiceRequestFor, taskView, type TaskRow } from './views.ts';

/**
 * Starting a task holds a place on it for this long. It is not a deadline for the worker (there
 * are no timers): it only decides when someone else may be shown a task that was opened and left.
 */
export const START_CLAIM_MS = 5 * 60_000;

export const BLOCKED_MESSAGE =
  'Too many of your answers to tasks with a known right answer were wrong, so new tasks are stopped for this wallet. Money you already earned is still yours.';

/** Stored in answers.check_reason (short codes); the worker sees the sentence. */
const REASON_TEXT: Record<string, string> = {
  wrong_known_answer: 'This task has a known right answer and yours did not match it, so it is not paid.',
  disagreed: 'Most people gave a different answer to this task, so it is not paid.',
  no_agreement: 'People gave too many different answers to this task, so nobody is paid for it.',
};
const PENDING_TEXT = 'Waiting for other people to answer the same task. You are paid when most of them agree with you.';

interface AnswerRow {
  id: string;
  task_id: string;
  worker_id: string;
  value: string | null;
  check_state: string;
  check_reason: string | null;
  started_at: number;
  submitted_at: number | null;
  duration_ms: number | null;
}

function requireCanWork(w: WorkerRow): void {
  if (w.test_state !== 'passed') fail(403, 'test_required', 'Please pass the test first.');
  if (w.blocked === 1) fail(403, 'blocked', w.blocked_reason ?? BLOCKED_MESSAGE);
  if (isPaused()) fail(503, 'paused', 'We are taking a short break. Please come back soon.');
}

// ---- list ----

interface ListedTask extends TaskRow {
  submitted: number;
  others_working: number;
  mine_working: number;
}

export function listTasks(w: WorkerRow): TasksRes {
  requireCanWork(w);
  const db = getDb();
  const at = now();
  const mine = { w: w.id, now: at, cutoff: at - START_CLAIM_MS };

  // Normal tasks: open, not expired, not answered by me. Test questions are never listed.
  const real = (
    db
      .prepare(
        `SELECT t.*,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.check_state != 'started') AS submitted,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.worker_id != @w AND a.check_state = 'started' AND a.started_at > @cutoff) AS others_working,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state = 'started' AND a.started_at > @cutoff) AS mine_working
         FROM tasks t
         WHERE t.state = 'open' AND t.kind IN ('platform', 'ai')
           AND (t.expires_at IS NULL OR t.expires_at > @now)
           AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state != 'started')`,
      )
      .all(mine) as ListedTask[]
  ).filter((t) => t.mine_working > 0 || hasFreeSlot(t.submitted, t.others_working, t.workers_needed));

  // Hidden checks I have not answered yet. Every worker gets each one once, so no place rule applies.
  const hidden = db
    .prepare(
      `SELECT t.* FROM tasks t JOIN known_answers k ON k.task_id = t.id AND k.use = 'hidden'
       WHERE t.kind = 'golden' AND t.state = 'open'
         AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state != 'started')`,
    )
    .all({ w: w.id }) as TaskRow[];

  return { tasks: mixTaskList(w.id, real, hidden, normalAnswersSinceLastHiddenCheck(w.id)).map(taskView) };
}

function normalAnswersSinceLastHiddenCheck(workerId: string): number {
  const r = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE a.worker_id = @w AND t.kind IN ('platform', 'ai') AND a.check_state != 'started'
         AND a.submitted_at > COALESCE(
           (SELECT MAX(a2.submitted_at) FROM answers a2 JOIN tasks t2 ON t2.id = a2.task_id
            WHERE a2.worker_id = @w AND t2.kind = 'golden' AND a2.check_state != 'started'), -1)`,
    )
    .get({ w: workerId }) as { n: number };
  return r.n;
}

// ---- start ----

/** The task, if a worker may work on it at all. Test questions answer as "no such task": they have their own route. */
function loadOpenTask(taskId: string): TaskRow {
  const t = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!t || t.kind === 'test') return fail(404, 'no_task', 'That task does not exist.');
  if (t.state !== 'open' || (t.expires_at != null && t.expires_at <= now())) return fail(409, 'task_closed', 'That task is no longer open.');
  return t;
}

const myAnswer = (taskId: string, workerId: string) =>
  getDb().prepare('SELECT * FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, workerId) as AnswerRow | undefined;

export function startTask(w: WorkerRow, taskId: string): StartRes {
  requireCanWork(w);
  const db = getDb();
  const task = loadOpenTask(taskId);
  const at = now();
  return db.transaction((): StartRes => {
    const mine = myAnswer(task.id, w.id);
    if (mine && mine.check_state !== 'started') return fail(409, 'already_answered', 'You already answered this task.');
    // Same edge as the SQL below (started_at > cutoff), so at any moment exactly one worker can hold a single-worker task.
    const stillMine = mine != null && mine.started_at > at - START_CLAIM_MS;
    // Starting again while my place is still held changes nothing: the clock keeps running from the first start.
    if (stillMine) return { startedAt: mine.started_at };

    if (task.kind !== 'golden') {
      const c = db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM answers WHERE task_id = @t AND check_state != 'started') AS submitted,
             (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state = 'started' AND started_at > @cutoff) AS others_working`,
        )
        .get({ t: task.id, w: w.id, cutoff: at - START_CLAIM_MS }) as { submitted: number; others_working: number };
      if (!hasFreeSlot(c.submitted, c.others_working, task.workers_needed)) return fail(409, 'task_taken', 'Someone else is on this task. Please pick another one.');
    }
    if (mine) {
      // I opened it long ago and came back: the time spent is counted from now, not from the old visit.
      db.prepare('UPDATE answers SET started_at = ? WHERE id = ?').run(at, mine.id);
    } else {
      db.prepare("INSERT INTO answers (id, task_id, worker_id, check_state, started_at) VALUES (?, ?, ?, 'started', ?)").run(newId('a'), task.id, w.id, at);
    }
    return { startedAt: at };
  })();
}

// ---- answer ----

export function submitAnswer(w: WorkerRow, taskId: string, body: Record<string, unknown>): AnswerRes {
  requireCanWork(w);
  const db = getDb();
  const task = loadOpenTask(taskId);
  const mine = myAnswer(task.id, w.id);
  if (!mine) return fail(409, 'not_started', 'Please open the task first.');
  if (mine.check_state !== 'started') return fail(409, 'already_answered', 'You already answered this task.');

  const v = validateAnswer(task.answer_type, body.value, parseJson<string[]>(task.options));
  if (!v.ok) return fail(400, 'bad_answer', v.reason);
  const value = v.value;

  db.transaction(() => {
    const at = now();
    const store = (state: 'passed' | 'failed' | 'pending', reason: string | null) =>
      db
        .prepare('UPDATE answers SET value = ?, check_state = ?, check_reason = ?, submitted_at = ?, duration_ms = ? WHERE id = ?')
        .run(JSON.stringify(value), state, reason, at, Math.max(0, at - mine.started_at), mine.id);

    if (task.kind === 'golden') checkHidden(w, task, mine.id, value, store);
    else if (task.workers_needed <= 1) {
      // One worker, no known answer: a valid answer is a passed answer.
      store('passed', null);
      pass(task, mine.id, w.id);
      closeTask(task.id, 'answered', value);
    } else {
      store('pending', null);
      logEvent('answer.pending', { workerId: w.id, taskId: task.id });
      settleAgreement(task);
    }
  })();

  // Read back what the checks decided for my answer (an agreement task may have settled just now, or still be waiting).
  const after = db.prepare('SELECT check_state, check_reason FROM answers WHERE id = ?').get(mine.id) as { check_state: string; check_reason: string | null };
  const check = after.check_state as CheckResult;
  const payment = db.prepare('SELECT id, state FROM payments WHERE answer_id = ?').get(mine.id) as { id: string; state: string } | undefined;
  return {
    answerId: mine.id,
    check,
    reason: check === 'pending' ? PENDING_TEXT : after.check_reason ? (REASON_TEXT[after.check_reason] ?? null) : null,
    invoiceRequest: payment ? invoiceRequestFor(payment.id) : null,
    queued: payment?.state === 'awaiting_channel',
  };
}

function pass(task: TaskRow, answerId: string, workerId: string): void {
  logEvent('answer.passed', { workerId, taskId: task.id });
  createPayment({ answerId, workerId, taskId: task.id, taskKind: task.kind, price: task.price });
}

function closeTask(taskId: string, state: 'answered' | 'no_agreement', result: AnswerValue | null): void {
  getDb().prepare('UPDATE tasks SET state = ?, result = ? WHERE id = ?').run(state, result == null ? null : JSON.stringify(result), taskId);
  logEvent(state === 'answered' ? 'task.answered' : 'task.no_agreement', { taskId });
}

/** Hidden check: compare with the known answer, update the worker's counters, block if the rule says so. A wrong answer is not paid. */
function checkHidden(
  w: WorkerRow,
  task: TaskRow,
  answerId: string,
  value: AnswerValue,
  store: (state: 'passed' | 'failed', reason: string | null) => void,
): void {
  const db = getDb();
  const k = db.prepare("SELECT answer FROM known_answers WHERE task_id = ? AND use = 'hidden'").get(task.id) as { answer: string } | undefined;
  if (!k) return fail(404, 'no_task', 'That task does not exist.'); // a hidden check without its answer cannot be checked; it is never listed either
  // Counters come from the row as it is now, not from the copy read at the start of the request.
  const cur = db.prepare('SELECT golden_seen, golden_correct, blocked FROM workers WHERE id = ?').get(w.id) as {
    golden_seen: number;
    golden_correct: number;
    blocked: number;
  };
  const outcome = gradeHiddenCheck(value, JSON.parse(k.answer) as AnswerValue, cur.golden_seen, cur.golden_correct);
  db.prepare('UPDATE workers SET golden_seen = ?, golden_correct = ? WHERE id = ?').run(outcome.seen, outcome.correctCount, w.id);

  if (outcome.correct) {
    store('passed', null);
    pass(task, answerId, w.id);
  } else {
    store('failed', 'wrong_known_answer');
    logEvent('answer.failed', { workerId: w.id, taskId: task.id }, { reason: 'wrong_known_answer' });
  }
  if (outcome.block && cur.blocked !== 1) {
    db.prepare('UPDATE workers SET blocked = 1, blocked_reason = ? WHERE id = ?').run(BLOCKED_MESSAGE, w.id);
    logEvent('worker.blocked', { workerId: w.id }, { seen: outcome.seen, correct: outcome.correctCount });
  }
}

/** Agreement task: look at every answer waiting on it and apply the majority rule. */
function settleAgreement(task: TaskRow): void {
  const db = getDb();
  const waiting = db
    .prepare("SELECT id, worker_id, value FROM answers WHERE task_id = ? AND check_state = 'pending' ORDER BY submitted_at, rowid")
    .all(task.id) as { id: string; worker_id: string; value: string }[];
  const values = waiting.map((a) => JSON.parse(a.value) as AnswerValue);
  const decision = decideAgreement(values, task.workers_needed);
  if (decision.status === 'wait' || decision.status === 'ask_more') return; // stays open; more workers will see it

  const setCheck = db.prepare('UPDATE answers SET check_state = ?, check_reason = ? WHERE id = ?');
  if (decision.status === 'no_agreement') {
    for (const a of waiting) {
      setCheck.run('failed', 'no_agreement', a.id);
      logEvent('answer.failed', { workerId: a.worker_id, taskId: task.id }, { reason: 'no_agreement' });
    }
    closeTask(task.id, 'no_agreement', null);
    return;
  }
  waiting.forEach((a, i) => {
    const v = values[i]!;
    if (sameAnswer(v, decision.winner)) {
      setCheck.run('passed', null, a.id);
      pass(task, a.id, a.worker_id);
    } else {
      setCheck.run('failed', 'disagreed', a.id);
      logEvent('answer.failed', { workerId: a.worker_id, taskId: task.id }, { reason: 'disagreed' });
    }
  });
  closeTask(task.id, 'answered', decision.winner);
}
