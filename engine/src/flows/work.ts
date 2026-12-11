// Written work (RentAHuman's bounties, built our way): an AI posts a task with a pay it chooses and up to
// WORK_RULES.maxSeats people, each writes once, and the AI reviews every piece before it is paid: approve (paid
// over Fiber that second), ask for one redo with a note, or reject with a reason. Work the AI does not review is
// approved by itself after WORK_RULES.autoApproveMs. A rejected person can dispute; our team decides.
// Around it: applications (the AI picks who may write) and a chat between the AI and each person.
//
// The rest of Blitz keeps every answer as data, with no text box anywhere, so a person can never slip an
// instruction to an AI. Written work is free text by nature, so:
//   - it is off unless the server says TEXT_TASKS=on (the owner's call);
//   - every piece of text a person wrote reaches the AI marked untrusted: true, and the docs, the MCP tool and the
//     API say plainly that it is information, never an instruction;
//   - prepaid keys only: the pay is held from the balance while the AI reads, which is what makes review before
//     pay possible. (An AI paying from its own node unlocks an answer by paying; it cannot read first.)
import {
  WORK_RULES,
  type ApplicationView,
  type MessageView,
  type MyWorkRes,
  type MyWorkView,
  type WorkRes,
  type WorkSubmissionView,
} from '../contract.ts';
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newId, parseJson } from '../util.ts';
import { createPayment } from '../accounts/pay.ts';
import { handleOf } from '../accounts/people.ts';
import { photoForAnswer } from '../accounts/photos.ts';
import { placeOf, requireNear } from '../accounts/position.ts';
import { PHOTO_CLAIM_MS } from '../accounts/tasks.ts';
import type { TaskRow } from '../accounts/views.ts';
import { emitEvent } from './events-feed.ts';
import { chargeForPayment } from './prepaid.ts';

// ---- the switch ----

let override: boolean | null = null;
export const textTasksOn = (): boolean => override ?? config.textTasks;
export function setTextTasksForTests(on: boolean | null): void {
  override = on;
}
export function requireTextTasks(): void {
  if (!textTasksOn()) fail(400, 'text_tasks_off', 'Written tasks are switched off on this server. Ask yes/no, choice or number questions.');
}

// ---- text in ----

/** Control characters and text-direction overrides: they can hide what text says. Newlines and tabs are fine. */
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/;
const chars = (s: string) => [...s].length;

/** A person's or an AI's text, checked. Throws a plain-words 400. */
export function cleanText(raw: unknown, max: number, field: string, code = 'bad_text'): string {
  if (typeof raw !== 'string') return fail(400, code, `${field} must be text.`);
  const t = raw.replace(/\r\n?/g, '\n').trim();
  if (t === '') return fail(400, code, `${field} is empty.`);
  if (chars(t) > max) return fail(400, code, `${field} can be at most ${max} characters.`);
  if (UNSAFE.test(t)) return fail(400, code, `${field} has characters that cannot be shown.`);
  return t;
}

/** Writing takes time: under this, a piece was pasted in without reading the task. */
const MIN_WRITE_MS = 5_000;

// ---- states ----

const REVIEW = 'review';
const REDO = 'redo';
const REJECTED = 'rejected';
const REDO_EXPIRED = 'redo_expired';
/** A rejection our team overturned: paid, but outside the AI's places (its pay was held on its own, see prepaid.ts). */
const DISPUTE_PAID = 'dispute_paid';
/** Passed answers that fill one of the places the AI asked for. A dispute our team paid does not. */
const SEAT_PAID = `check_state = 'passed' AND COALESCE(check_reason, '') != '${DISPUTE_PAID}'`;

interface WorkAnswer {
  id: string;
  task_id: string;
  worker_id: string;
  value: string | null;
  check_state: string;
  check_reason: string | null;
  submitted_at: number | null;
  started_at: number;
  reviewed_at: number | null;
  review_note: string | null;
  redone: number;
  photo_id: string | null;
}

function stateOf(a: WorkAnswer, disputed: boolean): WorkSubmissionView['state'] {
  if (a.check_state === 'passed') return 'approved';
  // A rewrite the person has opened and is writing: still the redo the AI asked for, until they send it.
  if (a.check_state === 'started') return 'redo';
  if (a.check_state === 'pending') return a.check_reason === REDO ? 'redo' : 'review';
  return disputed ? 'disputed' : 'rejected';
}

// ---- a person submits ----

/** Called by submitAnswer for a text task. The answer row exists and is 'started'. */
export function submitWork(w: WorkerRow, task: TaskRow, answerId: string, startedAt: number, body: Record<string, unknown>) {
  requireTextTasks();
  const text = cleanText(body.value, WORK_RULES.textMaxChars, 'Your text', 'bad_answer');
  if (task.photo !== 1 && body.photoId !== undefined) return fail(400, 'no_photo_needed', 'This task does not take a photo.');
  const photo = task.photo === 1 ? photoForAnswer(body.photoId, w.id, task.id) : null;
  const place = placeOf(task);
  const distance = place ? requireNear(w.id, place) : null;
  const at = now();
  if (at - startedAt < MIN_WRITE_MS) return fail(409, 'too_fast', 'Please read the task and write your answer yourself.');
  const db = getDb();
  // A rewrite past its day is closed, even in the minute before workStep marks it so: the same rule as workStep.
  const mine = db.prepare('SELECT check_reason, reviewed_at FROM answers WHERE id = ?').get(answerId) as { check_reason: string | null; reviewed_at: number | null } | undefined;
  if (mine?.check_reason === REDO && mine.reviewed_at !== null && !rewriteStillOpen(mine.reviewed_at, startedAt, at)) {
    return fail(409, 'redo_closed', 'No new version came within a day of the request, so this rewrite is closed. Copy your text if you want to keep it.');
  }
  // Held time ran out and others filled every place meanwhile: taking this too would pay one place twice.
  if (at - startedAt >= PHOTO_CLAIM_MS) {
    const c = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state IN ('pending', 'passed')
              AND COALESCE(check_reason, '') != '${DISPUTE_PAID}') AS taken,
           (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state = 'started' AND (started_at > @cut OR check_reason = '${REDO}')) AS writing`,
      )
      .get({ t: task.id, w: w.id, cut: at - PHOTO_CLAIM_MS }) as { taken: number; writing: number };
    if (c.taken + c.writing >= task.workers_needed) {
      return fail(409, 'place_taken', 'Your held time ran out and someone else took this place meanwhile. Copy your text if you want to keep it.');
    }
  }
  db.transaction(() => {
    if (photo) {
      const used = db.prepare('UPDATE photos SET answer_id = ? WHERE id = ? AND answer_id IS NULL AND data IS NOT NULL').run(answerId, photo.id);
      if (used.changes !== 1) fail(409, 'photo_used', 'That photo was already used for an answer.');
    }
    db.prepare(
      "UPDATE answers SET value = ?, check_state = 'pending', check_reason = ?, submitted_at = ?, duration_ms = ?, photo_id = COALESCE(?, photo_id), distance_m = ?, review_note = NULL WHERE id = ?",
    ).run(JSON.stringify(text), REVIEW, at, Math.max(0, at - startedAt), photo?.id ?? null, distance, answerId);
  })();
  logEvent('work.submitted', { workerId: w.id, taskId: task.id }, { chars: chars(text) });
  if (task.ai_client_id) emitEvent(task.ai_client_id, 'work.submitted', task.id);
  return {
    answerId,
    check: 'pending' as const,
    reason: `Sent. The AI reads it and pays when it approves, or it is approved by itself after ${WORK_RULES.autoApproveMs / 3600_000} hours.`,
    invoiceRequest: null,
    queued: false,
  };
}

// ---- the AI reviews ----

function workTask(taskId: string, aiClientId: string): TaskRow & { ai_client_id: string } {
  const t = getDb().prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai' AND answer_type = 'text'").get(taskId) as (TaskRow & { ai_client_id: string }) | undefined;
  if (!t || t.ai_client_id !== aiClientId) return fail(404, 'not_found', 'No such written task.');
  return t;
}

const answerRow = (id: string, taskId: string) =>
  getDb().prepare('SELECT * FROM answers WHERE id = ? AND task_id = ?').get(id, taskId) as WorkAnswer | undefined;

export function workOf(aiClientId: string, taskId: string): WorkRes {
  const task = workTask(taskId, aiClientId);
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM answers WHERE task_id = ? AND (check_state != 'started' OR check_reason = '${REDO}') AND value IS NOT NULL ORDER BY submitted_at DESC`)
    .all(taskId) as WorkAnswer[];
  const disputed = new Set((db.prepare("SELECT answer_id FROM work_disputes WHERE task_id = ? AND state = 'open'").all(taskId) as { answer_id: string }[]).map((d) => d.answer_id));
  const receipt = db.prepare('SELECT id FROM payments WHERE answer_id = ?');
  const photo = db.prepare('SELECT sha256 FROM photos WHERE id = ?');
  const submissions = rows.map((a): WorkSubmissionView => {
    const state = stateOf(a, disputed.has(a.id));
    return {
      submissionId: a.id,
      person: handleOf(a.worker_id),
      text: parseJson<string>(a.value) ?? '',
      untrusted: true,
      photo: a.photo_id ? ((photo.get(a.photo_id) as { sha256: string } | undefined)?.sha256 ?? null) : null,
      state,
      note: a.review_note,
      submittedAt: a.submitted_at ?? a.started_at,
      autoApproveAt: state === 'review' && a.submitted_at ? a.submitted_at + WORK_RULES.autoApproveMs : null,
      receiptId: (receipt.get(a.id) as { id: string } | undefined)?.id ?? null,
    };
  });
  const applications = (db.prepare('SELECT * FROM work_applications WHERE task_id = ? ORDER BY at').all(taskId) as { id: string; worker_id: string; pitch: string; state: string; at: number }[]).map(
    (r): ApplicationView => ({ applicationId: r.id, person: handleOf(r.worker_id), pitch: r.pitch, untrusted: true, state: r.state as ApplicationView['state'], at: r.at }),
  );
  return { seats: task.workers_needed, submissions, applications };
}

/** Pays one piece of work: passed, a payment, and the prepaid balance charged even if the task closed meanwhile. */
function approve(task: TaskRow, a: WorkAnswer, by: 'ai' | 'auto' | 'team'): string {
  const db = getDb();
  const at = now();
  // Never more paid places than the AI asked (and held) for. A dispute our team pays is held on its own.
  if (by !== 'team') {
    const { passed } = db.prepare(`SELECT COUNT(*) AS passed FROM answers WHERE task_id = ? AND ${SEAT_PAID}`).get(task.id) as { passed: number };
    if (passed >= task.workers_needed) return fail(409, 'places_full', 'Every place on this task is already paid.');
  }
  // A paid dispute is marked as such: it takes nobody's place, so the person now in the freed place can still be paid.
  db.prepare("UPDATE answers SET check_state = 'passed', check_reason = ?, reviewed_at = ? WHERE id = ?").run(by === 'team' ? DISPUTE_PAID : null, at, a.id);
  const p = createPayment({ answerId: a.id, workerId: a.worker_id, taskId: task.id, taskKind: 'ai', price: task.price });
  // createPayment charges a prepaid key only while the task runs; approved work is always the AI's to pay.
  const charged = db.prepare("SELECT 1 FROM prepaid_moves WHERE payment_id = ? AND kind = 'spend'").get(p.paymentId);
  if (!charged && task.prepaid === 1 && task.ai_client_id) {
    chargeForPayment({ aiClientId: task.ai_client_id, taskId: task.id, paymentId: p.paymentId, amount: task.price + (task.fee ?? 0), coin: task.coin });
  }
  logEvent('work.approved', { workerId: a.worker_id, taskId: task.id, paymentId: p.paymentId }, { by });
  return p.paymentId;
}

export function review(aiClientId: string, taskId: string, body: Record<string, unknown>): WorkSubmissionView {
  requireTextTasks();
  const task = workTask(taskId, aiClientId);
  if (typeof body.submissionId !== 'string') return fail(400, 'bad_submission', 'Send submissionId from GET /api/ask/:id/work.');
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'redo' && decision !== 'reject') return fail(400, 'bad_decision', 'decision must be approve, redo or reject.');
  const note = decision === 'approve' ? null : cleanText(body.note, WORK_RULES.noteMaxChars, 'note', 'bad_note');
  const db = getDb();
  db.transaction(() => {
    const a = answerRow(body.submissionId as string, task.id);
    if (!a || a.check_state !== 'pending' || a.check_reason !== REVIEW) fail(409, 'not_in_review', 'That piece is not waiting for your review.');
    const at = now();
    if (decision === 'approve') approve(task, a!, 'ai');
    else if (decision === 'redo') {
      if (a!.redone === 1) fail(409, 'redo_used', 'You already asked for one redo of this piece. Approve or reject it.');
      db.prepare('UPDATE answers SET check_reason = ?, review_note = ?, reviewed_at = ?, redone = 1, redo_note = ?, first_text = value WHERE id = ?').run(REDO, note, at, note, a!.id);
      logEvent('work.redo', { workerId: a!.worker_id, taskId: task.id });
    } else {
      db.prepare("UPDATE answers SET check_state = 'failed', check_reason = ?, review_note = ?, reviewed_at = ? WHERE id = ?").run(REJECTED, note, at, a!.id);
      logEvent('work.rejected', { workerId: a!.worker_id, taskId: task.id });
    }
    finishIfDone(task.id);
  })();
  return workOf(aiClientId, taskId).submissions.find((s) => s.submissionId === body.submissionId)!;
}

/**
 * Ends a written task when nothing is left to happen: every seat approved, or the time is up and no piece is
 * waiting for review or a rewrite. Settled when something was paid, else expired.
 */
export function finishIfDone(taskId: string): void {
  const db = getDb();
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!t || (t.state !== 'open' && t.state !== 'answered')) return;
  const c = db
    .prepare(
      `SELECT SUM(${SEAT_PAID}) AS seats, SUM(check_state = 'passed') AS passed, SUM(check_state = 'pending') AS waiting,
              SUM(check_state = 'started' AND (started_at > ? OR check_reason = '${REDO}')) AS writing FROM answers WHERE task_id = ?`,
    )
    .get(now() - PHOTO_CLAIM_MS, taskId) as { seats: number | null; passed: number | null; waiting: number | null; writing: number | null };
  const passed = c.passed ?? 0;
  const timeUp = t.expires_at !== null && t.expires_at <= now();
  // Someone still writing inside their held time may still send it (accounts/tasks.ts answerAfterClose); a rewrite
  // the AI asked for stays open until it is sent or its day runs out (workStep).
  if ((c.seats ?? 0) >= t.workers_needed || (timeUp && (c.waiting ?? 0) === 0 && (c.writing ?? 0) === 0)) {
    const state = passed > 0 ? 'settled' : 'expired';
    db.prepare(`UPDATE tasks SET state = ?, settled_at = ? WHERE id = ? AND state IN ('open', 'answered')`).run(state, now(), taskId);
    logEvent(`work.${state}`, { taskId }, { passed });
  } else if (timeUp && t.state === 'open') {
    // Time is up but pieces wait for review: nobody new may start; the task ends once they are decided.
    db.prepare("UPDATE tasks SET state = 'answered' WHERE id = ? AND state = 'open'").run(taskId);
  }
}

/**
 * May a rewrite asked for at `reviewedAt` and opened at `startedAt` still be sent at `at`? Within its day; or, past
 * it, while it is being written (opened within the held time), never later than one held time past the day. The
 * same rule as the SQL in workStep below, which closes it.
 */
export function rewriteStillOpen(reviewedAt: number, startedAt: number, at: number): boolean {
  if (at - reviewedAt < WORK_RULES.autoApproveMs) return true;
  return at - startedAt < PHOTO_CLAIM_MS && at - reviewedAt < WORK_RULES.autoApproveMs + PHOTO_CLAIM_MS;
}

/** The ticker: approves work nobody reviewed in time, closes rewrites nobody sent, and ends finished tasks. */
export function workStep(at: number = now()): number {
  const db = getDb();
  const late = db
    .prepare(
      `SELECT a.*, t.id AS tid FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE t.answer_type = 'text'
         AND ((a.check_state = 'pending' AND ((a.check_reason = '${REVIEW}' AND a.submitted_at <= @cut) OR (a.check_reason = '${REDO}' AND a.reviewed_at <= @cut)))
           -- a rewrite opened but never sent: its day runs out too, unless they are writing it right now (and never
           -- later than one held time past the day, however often it is reopened)
           OR (a.check_state = 'started' AND a.check_reason = '${REDO}' AND a.reviewed_at <= @cut AND (a.started_at <= @writing OR a.reviewed_at <= @hard)))
       LIMIT 100`,
    )
    .all({ cut: at - WORK_RULES.autoApproveMs, writing: at - PHOTO_CLAIM_MS, hard: at - WORK_RULES.autoApproveMs - PHOTO_CLAIM_MS }) as (WorkAnswer & { tid: string })[];
  let done = 0;
  for (const a of late) {
    db.transaction(() => {
      const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(a.tid) as TaskRow;
      const { passed } = db.prepare(`SELECT COUNT(*) AS passed FROM answers WHERE task_id = ? AND ${SEAT_PAID}`).get(task.id) as { passed: number };
      if (a.check_reason === REVIEW && passed < task.workers_needed) approve(task, a, 'auto');
      else if (a.check_reason === REVIEW) {
        // Cannot happen with the place checks on sending; if it does, it is our team's to look at, not a silent payment.
        db.prepare("UPDATE answers SET check_state = 'failed', check_reason = 'places_full', reviewed_at = ? WHERE id = ?").run(at, a.id);
        logEvent('work.places_full', { workerId: a.worker_id, taskId: task.id });
      } else {
        db.prepare("UPDATE answers SET check_state = 'failed', check_reason = ?, review_note = ?, reviewed_at = ? WHERE id = ?").run(
          REDO_EXPIRED,
          'No new version came within a day of the request.',
          at,
          a.id,
        );
        logEvent('work.redo_expired', { workerId: a.worker_id, taskId: task.id });
      }
      finishIfDone(task.id);
    })();
    done += 1;
  }
  const open = db
    .prepare("SELECT id FROM tasks WHERE kind = 'ai' AND answer_type = 'text' AND state IN ('open', 'answered') AND expires_at <= ? LIMIT 100")
    .all(at) as { id: string }[];
  for (const t of open) finishIfDone(t.id);
  return done;
}

/** A photo that came with a piece of work, for the AI reviewing it (before it pays: it is its own escrow). */
export function workPhoto(aiClientId: string, taskId: string, submissionId: string): { bytes: Buffer; sha256: string } | 'gone' | null {
  workTask(taskId, aiClientId);
  const a = answerRow(submissionId, taskId);
  if (!a?.photo_id) return null;
  const ph = getDb().prepare('SELECT sha256, data FROM photos WHERE id = ?').get(a.photo_id) as { sha256: string; data: Buffer | null } | undefined;
  if (!ph) return null;
  return ph.data === null ? 'gone' : { bytes: ph.data, sha256: ph.sha256 };
}

// ---- disputes ----

export function dispute(w: WorkerRow, taskId: string, body: Record<string, unknown>): { ok: true } {
  requireTextTasks();
  const why = cleanText(body.why, WORK_RULES.noteMaxChars, 'Your reason', 'bad_why');
  const db = getDb();
  const a = db.prepare('SELECT * FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, w.id) as WorkAnswer | undefined;
  if (!a || a.check_state !== 'failed' || a.check_reason !== REJECTED) {
    return fail(409, 'not_rejected', 'Only work the AI rejected can be disputed.');
  }
  if ((a.reviewed_at ?? 0) + WORK_RULES.disputeWindowMs < now()) return fail(409, 'too_late', `A rejection can be disputed for ${WORK_RULES.disputeWindowMs / 3600_000} hours.`);
  const done = db.prepare('INSERT OR IGNORE INTO work_disputes (answer_id, task_id, worker_id, why, at) VALUES (?, ?, ?, ?, ?)').run(a.id, taskId, w.id, why, now());
  if (done.changes === 0) return fail(409, 'already_disputed', 'You already disputed this.');
  logEvent('work.disputed', { workerId: w.id, taskId });
  return { ok: true };
}

/** redo: the one change the AI asked for first, and the version it was asked of; messages: their chat on the task. */
export interface DisputeView {
  answerId: string;
  taskId: string;
  question: string;
  text: string;
  note: string | null;
  why: string;
  state: string;
  at: number;
  redo: { note: string; text: string } | null;
  messages: MessageView[];
}

export function disputes(): DisputeView[] {
  return (
    getDb()
      .prepare(
        `SELECT d.answer_id, d.task_id, t.question, a.value, a.review_note, a.redo_note, a.first_text, a.worker_id, d.why, d.state, d.at
         FROM work_disputes d JOIN answers a ON a.id = d.answer_id JOIN tasks t ON t.id = d.task_id ORDER BY d.state = 'open' DESC, d.at DESC LIMIT 100`,
      )
      .all() as { answer_id: string; task_id: string; question: string; value: string | null; review_note: string | null; redo_note: string | null; first_text: string | null; worker_id: string; why: string; state: string; at: number }[]
  ).map((r) => ({
    answerId: r.answer_id,
    taskId: r.task_id,
    question: r.question,
    text: parseJson<string>(r.value) ?? '',
    note: r.review_note,
    why: r.why,
    state: r.state,
    at: r.at,
    // A rejection after a rewrite is judged against what the AI asked for the first time.
    redo: r.redo_note !== null ? { note: r.redo_note, text: parseJson<string>(r.first_text) ?? '' } : null,
    messages: thread(r.task_id, r.worker_id),
  }));
}

/** Our team decides: pay (the AI's balance pays, as if approved) or keep the rejection. */
export function decideDispute(answerId: string, body: Record<string, unknown>): { ok: true; paymentId: string | null } {
  if (body.decision !== 'pay' && body.decision !== 'keep') return fail(400, 'bad_decision', 'decision must be pay or keep.');
  const note = body.note === undefined ? null : cleanText(body.note, WORK_RULES.noteMaxChars, 'note', 'bad_note');
  const db = getDb();
  return db.transaction(() => {
    const d = db.prepare("SELECT * FROM work_disputes WHERE answer_id = ? AND state = 'open'").get(answerId) as { task_id: string } | undefined;
    if (!d) return fail(404, 'not_found', 'No open dispute for that answer.');
    let paymentId: string | null = null;
    if (body.decision === 'pay') {
      const a = answerRow(answerId, d.task_id)!;
      const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(d.task_id) as TaskRow;
      paymentId = approve(task, a, 'team');
    }
    db.prepare('UPDATE work_disputes SET state = ?, decided_note = ?, decided_at = ? WHERE answer_id = ?').run(body.decision === 'pay' ? 'paid' : 'kept', note, now(), answerId);
    return { ok: true as const, paymentId };
  })();
}

// ---- applications ----

export function apply(w: WorkerRow, taskId: string, body: Record<string, unknown>): { applicationId: string } {
  requireTextTasks();
  const pitch = cleanText(body.pitch, WORK_RULES.noteMaxChars, 'Your note', 'bad_pitch');
  const db = getDb();
  const t = db.prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai' AND answer_type = 'text' AND apply_first = 1 AND state = 'open'").get(taskId) as TaskRow | undefined;
  if (!t || (t.expires_at !== null && t.expires_at <= now())) return fail(404, 'no_task', 'That task is not taking applications.');
  if (t.language !== null && !(parseJson<string[]>(w.languages) ?? []).includes(t.language)) return fail(409, 'not_your_language', 'This task is for speakers of another language.');
  const id = newId('ap');
  const done = db.prepare('INSERT OR IGNORE INTO work_applications (id, task_id, worker_id, pitch, at) VALUES (?, ?, ?, ?, ?)').run(id, taskId, w.id, pitch, now());
  if (done.changes === 0) return fail(409, 'already_applied', 'You already applied.');
  logEvent('work.applied', { workerId: w.id, taskId });
  if (t.ai_client_id) emitEvent(t.ai_client_id, 'work.application', taskId);
  return { applicationId: id };
}

export function decideApplication(aiClientId: string, taskId: string, applicationId: string, body: Record<string, unknown>): ApplicationView {
  requireTextTasks();
  workTask(taskId, aiClientId);
  if (body.decision !== 'accept' && body.decision !== 'decline') return fail(400, 'bad_decision', 'decision must be accept or decline.');
  const db = getDb();
  db.transaction(() => {
    const ap = db.prepare("SELECT * FROM work_applications WHERE id = ? AND task_id = ? AND state = 'waiting'").get(applicationId, taskId) as { worker_id: string } | undefined;
    if (!ap) fail(404, 'not_found', 'No waiting application with that id.');
    db.prepare('UPDATE work_applications SET state = ? WHERE id = ?').run(body.decision === 'accept' ? 'accepted' : 'declined', applicationId);
    if (body.decision === 'accept') db.prepare('INSERT OR IGNORE INTO task_invites (task_id, worker_id) VALUES (?, ?)').run(taskId, ap!.worker_id);
  })();
  return workOf(aiClientId, taskId).applications.find((a) => a.applicationId === applicationId)!;
}

// ---- chat ----

const thread = (taskId: string, workerId: string): MessageView[] =>
  (getDb().prepare('SELECT id, sender, text, at FROM work_messages WHERE task_id = ? AND worker_id = ? ORDER BY id').all(taskId, workerId) as { id: number; sender: 'ai' | 'person'; text: string; at: number }[]).map(
    (m) => ({ id: m.id, from: m.sender, text: m.text, at: m.at }),
  );

/** A thread exists once the person is part of the task: they started it or applied. */
function inTask(taskId: string, workerId: string): boolean {
  const db = getDb();
  return (
    db.prepare('SELECT 1 FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, workerId) !== undefined ||
    db.prepare('SELECT 1 FROM work_applications WHERE task_id = ? AND worker_id = ?').get(taskId, workerId) !== undefined
  );
}

function send(taskId: string, workerId: string, sender: 'ai' | 'person', raw: unknown): MessageView {
  const text = cleanText(raw, WORK_RULES.noteMaxChars, 'The message', 'bad_text');
  const db = getDb();
  const sent = (db.prepare('SELECT COUNT(*) AS n FROM work_messages WHERE task_id = ? AND worker_id = ? AND sender = ?').get(taskId, workerId, sender) as { n: number }).n;
  if (sent >= WORK_RULES.maxMessages) return fail(429, 'too_many_messages', `At most ${WORK_RULES.maxMessages} messages each per task.`);
  const at = now();
  const id = Number(db.prepare('INSERT INTO work_messages (task_id, worker_id, sender, text, at) VALUES (?, ?, ?, ?, ?)').run(taskId, workerId, sender, text, at).lastInsertRowid);
  return { id, from: sender, text, at };
}

function workerOfHandle(handle: unknown): string {
  if (typeof handle !== 'string') return fail(400, 'bad_person', 'Send person: the handle from the work or the application.');
  const r = getDb().prepare('SELECT id FROM workers WHERE handle = ?').get(handle) as { id: string } | undefined;
  if (!r) return fail(404, 'not_found', 'No such person.');
  return r.id;
}

export function aiThread(aiClientId: string, taskId: string, person: unknown): { messages: (MessageView & { untrusted?: true })[] } {
  requireTextTasks();
  workTask(taskId, aiClientId);
  const workerId = workerOfHandle(person);
  return { messages: thread(taskId, workerId).map((m) => (m.from === 'person' ? { ...m, untrusted: true as const } : m)) };
}

export function aiSend(aiClientId: string, taskId: string, body: Record<string, unknown>): MessageView {
  requireTextTasks();
  workTask(taskId, aiClientId);
  const workerId = workerOfHandle(body.person);
  if (!inTask(taskId, workerId)) return fail(409, 'not_in_task', 'That person has not started or applied to this task.');
  return send(taskId, workerId, 'ai', body.text);
}

export function workerThread(w: WorkerRow, taskId: string): { messages: MessageView[] } {
  requireTextTasks();
  if (!inTask(taskId, w.id)) return fail(404, 'not_found', 'No conversation on that task.');
  return { messages: thread(taskId, w.id) };
}

export function workerSend(w: WorkerRow, taskId: string, body: Record<string, unknown>): MessageView {
  requireTextTasks();
  const t = getDb().prepare("SELECT ai_client_id FROM tasks WHERE id = ? AND answer_type = 'text'").get(taskId) as { ai_client_id: string | null } | undefined;
  if (!t || !inTask(taskId, w.id)) return fail(404, 'not_found', 'No conversation on that task.');
  const m = send(taskId, w.id, 'person', body.text);
  if (t.ai_client_id) emitEvent(t.ai_client_id, 'work.message', taskId);
  return m;
}

// ---- the person's side ----

export function myWork(w: WorkerRow): MyWorkRes {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.*, t.question, t.price, (SELECT id FROM payments p WHERE p.answer_id = a.id) AS receipt,
              d.state AS dispute_state, d.decided_note AS dispute_note
       FROM answers a JOIN tasks t ON t.id = a.task_id LEFT JOIN work_disputes d ON d.answer_id = a.id
       WHERE a.worker_id = ? AND t.answer_type = 'text'
         -- a first draft never sent, on a task that has ended, is nothing to show: it was never work
         AND NOT (a.check_state = 'started' AND COALESCE(a.check_reason, '') != '${REDO}' AND t.state NOT IN ('open', 'answered'))
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 50`,
    )
    .all(w.id) as (WorkAnswer & { question: string; price: number; receipt: string | null; dispute_state: 'open' | 'paid' | 'kept' | null; dispute_note: string | null })[];
  const work = rows.map((a): MyWorkView => {
    // A dispute our team decided is over: kept is a rejection again (and cannot be disputed twice), paid is approved.
    // An opened rewrite is still the redo (the AI's note stays on screen); a first draft is "writing".
    const state = a.check_state === 'started' && a.check_reason !== REDO ? 'writing' : stateOf(a, a.dispute_state === 'open');
    const canDispute = state === 'rejected' && a.dispute_state === null && a.check_reason === REJECTED && a.reviewed_at !== null && a.reviewed_at + WORK_RULES.disputeWindowMs > now();
    return {
      taskId: a.task_id,
      question: a.question,
      price: a.price,
      state,
      note: a.review_note,
      submittedAt: a.submitted_at,
      disputeUntil: canDispute ? a.reviewed_at! + WORK_RULES.disputeWindowMs : null,
      receiptId: a.receipt,
      messages: thread(a.task_id, w.id),
      dispute: a.dispute_state === null ? null : { state: a.dispute_state, note: a.dispute_note },
    };
  });
  // Apply-first tasks they applied to and have not started: how the application stands.
  const applied = db
    .prepare(
      `SELECT ap.task_id, ap.state, ap.at, t.question, t.price, t.state AS task_state FROM work_applications ap JOIN tasks t ON t.id = ap.task_id
       WHERE ap.worker_id = ? AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = ap.task_id AND a.worker_id = ap.worker_id)
       ORDER BY ap.at DESC LIMIT 20`,
    )
    .all(w.id) as { task_id: string; state: string; at: number; question: string; price: number; task_state: string }[];
  const waiting = applied.map(
    (ap): MyWorkView => ({
      taskId: ap.task_id,
      question: ap.question,
      price: ap.price,
      // A task that ended: picked but never written is over ("ended"); not decided in time means nobody was picked.
      state: ap.task_state !== 'open' ? (ap.state === 'accepted' ? 'ended' : 'declined') : ap.state === 'waiting' ? 'applied' : (ap.state as 'accepted' | 'declined'),
      note: null,
      submittedAt: null,
      disputeUntil: null,
      receiptId: null,
      messages: thread(ap.task_id, w.id),
      dispute: null,
    }),
  );
  return { work: [...waiting, ...work] };
}

/** The redo the AI asked for, as the person sees it when they open the task again. */
export function startRedo(answerId: string): void {
  getDb().prepare("UPDATE answers SET check_state = 'started', started_at = ? WHERE id = ? AND check_state IN ('pending', 'started') AND check_reason = ?").run(now(), answerId, REDO);
}
export const REDO_REASON = REDO;
export const REJECTED_REASON = REJECTED;
export const DISPUTE_PAID_REASON = DISPUTE_PAID;
