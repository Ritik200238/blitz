// A job's life after it is posted: check-ins that pay as people work, money paid back for things they bought,
// ending a shift, and the AI pausing, changing or cancelling the job (with a quote first). Plus the ticker step.
//
// Cancelling never takes pay from people who already worked: what they sent is still reviewed (and paid when
// approved), a shift's check-ins so far stay paid, and only money nobody can still earn goes back to the balance,
// at once. The quote says exactly that before anything changes.
import { requireAllowed } from './screen.ts';
import { noteBalance, rearmBalance } from './low-balance.ts';
import { requireWithinLimits } from './limits.ts';
import { randomBytes } from 'node:crypto';
import { JOB_RULES, WORK_RULES, type CancelQuote, type CheckInRes, type JobSpec } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newId } from '../util.ts';
import { jobOf, mostCostPerPerson, sliceOf, slotsOf } from '../accounts/job-spec.ts';
import { photoForAnswer } from '../accounts/photos.ts';
import { placeOf, requireNear } from '../accounts/position.ts';
import { claimMs } from '../accounts/tasks.ts';
import { invoiceRequestFor, type TaskRow } from '../accounts/views.ts';
import { emitEvent } from './events-feed.ts';
import { feeFor } from './fee.ts';
import { checkInView, doneSlots, openSlot, payItem, REVIEW_MS_SQL, reviewMsOf, shortText } from './jobs.ts';
import { prepaidBalance } from './prepaid.ts';
import { finishIfDone, requireTextTasks } from './work.ts';

const jobTask = (taskId: string): (TaskRow & { job: string }) | null => {
  const t = getDb().prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai' AND answer_type = 'text' AND job IS NOT NULL").get(taskId) as (TaskRow & { job: string }) | undefined;
  return t ?? null;
};

/** The AI's own job, or a 404 that looks the same as "no such job". */
function aiJob(aiClientId: string, taskId: string): TaskRow & { job: string } {
  const t = jobTask(taskId);
  if (!t || t.ai_client_id !== aiClientId) return fail(404, 'not_found', 'No such job.');
  return t;
}

interface MyAnswer { id: string; task_id: string; worker_id: string; check_state: string; started_at: number; shift_ended_at: number | null; proof: string | null }
const myAnswer = (taskId: string, workerId: string) =>
  getDb().prepare('SELECT id, task_id, worker_id, check_state, started_at, shift_ended_at, proof FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, workerId) as MyAnswer | undefined;

// ---------------------------------------------------------------------------------------------
// Check-ins: paid while you work
// ---------------------------------------------------------------------------------------------


/**
 * A person on a shift checks in: at a place, a live photo taken there (and their position inside the job's area);
 * elsewhere, a short note of what they did (a photo optional). Each check-in pays its stretch at once.
 */
export function checkIn(w: WorkerRow, taskId: string, body: Record<string, unknown>): CheckInRes {
  requireTextTasks();
  const task = jobTask(taskId);
  const job = task ? jobOf(task) : null;
  if (!task || !job || job.pay?.type !== 'hourly') return fail(404, 'no_task', 'That job is not paid by the hour.');
  if (task.state !== 'open' && task.state !== 'answered') return fail(409, 'task_closed', 'This job has ended.');
  const mine = myAnswer(task.id, w.id);
  if (!mine || mine.check_state !== 'started') return fail(409, 'not_started', 'Start the shift first.');
  if (mine.shift_ended_at !== null) return fail(409, 'shift_over', 'This shift has ended.');
  const at = now();
  const slot = openSlot(task, mine.started_at, at, doneSlots(mine.id));
  if (!slot) return fail(409, 'shift_over', 'This shift is over. Send your report to finish.');
  if (at < slot.from) {
    const mins = Math.ceil((slot.from - at) / 60_000);
    // Said apart from "too early" so a person who just checked in knows it counted.
    return fail(409, doneSlots(mine.id).has(slot.slot - 1) ? 'already_checked_in' : 'too_early', `The next check-in opens in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  const place = placeOf(task);
  const photo = body.photoId === undefined ? null : photoForAnswer(body.photoId, w.id, task.id);
  if (place && !photo) return fail(400, 'photo_needed', 'Take a photo where you are to check in.');
  const distance = place ? requireNear(w.id, place) : null;
  // Away from a place, a note of what was done is the proof of work.
  const note = shortText(body.note, JOB_RULES.answerMaxChars, 'Your note', 'bad_note', place !== null) ?? null;
  if (!place && (note === null || [...note].length < 10)) return fail(400, 'bad_note', 'Write a few words on what you did in this stretch.');
  const amount = sliceOf(task.price, job.pay);
  const db = getDb();
  const id = newId('ci');
  const paymentId = db.transaction(() => {
    const taken = db.prepare('INSERT OR IGNORE INTO job_checkins (id, task_id, worker_id, answer_id, slot, photo_id, note, distance_m, amount, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, task.id, w.id, mine.id, slot.slot, photo?.id ?? null, note, distance, amount, at);
    // Two check-ins at once (a double tap): only one is paid.
    if (taken.changes === 0) fail(409, 'already_checked_in', 'You already checked in for this stretch.');
    if (photo) {
      const used = db.prepare('UPDATE photos SET answer_id = ? WHERE id = ? AND answer_id IS NULL AND data IS NOT NULL').run(mine.id, photo.id);
      if (used.changes !== 1) fail(409, 'photo_used', 'That photo was already used.');
    }
    const pid = payItem(task, w.id, amount, 'slice', `${job.preset === 'in_person' || place ? 'On site' : 'Working'}: stretch ${slot.slot + 1} of ${slotsOf(job.pay as Extract<JobSpec['pay'], { type: 'hourly' }>)}`);
    db.prepare('UPDATE job_checkins SET payment_id = ? WHERE id = ?').run(pid, id);
    return pid;
  })();
  logEvent('job.checkin', { workerId: w.id, taskId: task.id, paymentId }, { slot: slot.slot, amount, distance });
  if (task.ai_client_id) emitEvent(task.ai_client_id, 'job.checkin', task.id);
  const row = db.prepare('SELECT * FROM job_checkins WHERE id = ?').get(id) as Parameters<typeof checkInView>[0];
  const p = db.prepare('SELECT state FROM payments WHERE id = ?').get(paymentId) as { state: string };
  return { checkIn: checkInView(row), invoiceRequest: invoiceRequestFor(paymentId), queued: p.state === 'awaiting_channel' };
}

/** Ends a shift early, by the person or by the AI. What was checked in stays paid; with any, it goes to review. */
export function endShift(taskId: string, workerId: string, by: 'person' | 'ai'): { ended: true } {
  const db = getDb();
  db.transaction(() => {
    const task = jobTask(taskId);
    if (!task || jobOf(task)?.pay?.type !== 'hourly') fail(404, 'not_found', 'That job is not paid by the hour.');
    const mine = myAnswer(taskId, workerId);
    if (!mine || mine.check_state !== 'started' || mine.shift_ended_at !== null) fail(409, 'shift_over', 'There is no shift running.');
    closeShift(task!, mine!, now());
  })();
  logEvent('job.shift_ended', { workerId, taskId }, { by });
  const t = jobTask(taskId);
  if (t?.ai_client_id) emitEvent(t.ai_client_id, 'job.shift_ended', taskId);
  return { ended: true };
}

/** A shift is over: with check-ins it becomes a report waiting for review (bonuses are decided there); without, it frees its place. */
function closeShift(task: TaskRow, a: MyAnswer, at: number): void {
  const db = getDb();
  const n = (db.prepare('SELECT COUNT(*) AS n FROM job_checkins WHERE answer_id = ?').get(a.id) as { n: number }).n;
  if (n > 0) {
    db.prepare("UPDATE answers SET value = COALESCE(value, '\"\"'), check_state = 'pending', check_reason = 'review', submitted_at = ?, duration_ms = ?, shift_ended_at = ? WHERE id = ? AND check_state = 'started'")
      .run(at, Math.max(0, at - a.started_at), at, a.id);
  } else {
    db.prepare("UPDATE answers SET check_state = 'failed', check_reason = 'shift_ended', submitted_at = ?, shift_ended_at = ? WHERE id = ? AND check_state = 'started'").run(at, at, a.id);
  }
  finishIfDone(task.id);
}

// ---------------------------------------------------------------------------------------------
// Money paid back (expenses)
// ---------------------------------------------------------------------------------------------

/** A person asks to be paid back for something they bought for the job: an amount, a receipt photo, a note. */
export function claimExpense(w: WorkerRow, taskId: string, body: Record<string, unknown>): { claimId: string } {
  requireTextTasks();
  const task = jobTask(taskId);
  const job = task ? jobOf(task) : null;
  if (!task || !job?.expensesMax) return fail(404, 'no_task', 'This job pays nothing back.');
  const mine = myAnswer(task.id, w.id);
  if (!mine || mine.check_state !== 'started') return fail(409, 'not_started', 'Claim money back while you work on the job.');
  const amount = body.amount;
  const db = getDb();
  const used = (db.prepare("SELECT COALESCE(SUM(claimed), 0) AS n FROM job_claims WHERE task_id = ? AND worker_id = ? AND kind = 'expense' AND state != 'declined'").get(task.id, w.id) as { n: number }).n;
  const left = job.expensesMax - used;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > left) {
    return fail(400, 'bad_amount', left > 0 ? `amount must be a whole number of units from 1 to ${left}.` : 'You have claimed all this job pays back.');
  }
  const photo = photoForAnswer(body.photoId, w.id, task.id);
  const note = shortText(body.note, JOB_RULES.answerMaxChars, 'What you bought', 'bad_note', false)!;
  const id = newId('cl');
  db.transaction(() => {
    const u = db.prepare('UPDATE photos SET answer_id = ? WHERE id = ? AND answer_id IS NULL AND data IS NOT NULL').run(mine.id, photo.id);
    if (u.changes !== 1) fail(409, 'photo_used', 'That photo was already used.');
    db.prepare("INSERT INTO job_claims (id, task_id, worker_id, kind, claimed, note, photo_id, at) VALUES (?, ?, ?, 'expense', ?, ?, ?, ?)").run(id, task.id, w.id, amount, note, photo.id, now());
  })();
  logEvent('job.claim', { workerId: w.id, taskId: task.id }, { kind: 'expense', amount });
  if (task.ai_client_id) emitEvent(task.ai_client_id, 'job.claim', task.id);
  return { claimId: id };
}

/** The AI decides a claim: approve (all or part, paid at once) or decline with a reason. */
export function decideClaim(aiClientId: string, taskId: string, claimId: string, body: Record<string, unknown>): { ok: true; paymentId: string | null } {
  requireTextTasks();
  const task = aiJob(aiClientId, taskId);
  if (body.decision !== 'approve' && body.decision !== 'decline') return fail(400, 'bad_decision', 'decision must be approve or decline.');
  const reason = body.decision === 'decline' ? shortText(body.reason, WORK_RULES.noteMaxChars, 'reason', 'bad_note', false)! : (shortText(body.reason, WORK_RULES.noteMaxChars, 'reason', 'bad_note', true) ?? null);
  if (reason !== null) requireAllowed([reason]);
  const db = getDb();
  return db.transaction(() => {
    const c = db.prepare("SELECT * FROM job_claims WHERE id = ? AND task_id = ? AND state = 'claimed'").get(claimId, task.id) as { worker_id: string; claimed: number; note: string } | undefined;
    if (!c) return fail(404, 'not_found', 'No waiting claim with that id.');
    if (body.decision === 'decline') {
      db.prepare("UPDATE job_claims SET state = 'declined', reason = ?, decided_at = ? WHERE id = ?").run(reason, now(), claimId);
      return { ok: true as const, paymentId: null };
    }
    const amount = body.amount === undefined ? c.claimed : body.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > c.claimed) return fail(400, 'bad_amount', `amount must be 1 to ${c.claimed} (what was claimed).`);
    const paymentId = payItem(task, c.worker_id, amount, 'expense', 'Money paid back for the job');
    db.prepare("UPDATE job_claims SET state = 'approved', approved = ?, reason = ?, payment_id = ?, decided_at = ? WHERE id = ?").run(amount, reason, paymentId, now(), claimId);
    return { ok: true as const, paymentId };
  })();
}

// ---------------------------------------------------------------------------------------------
// The AI changes its job: pause, resume, edit, cancel
// ---------------------------------------------------------------------------------------------

export function setPaused(aiClientId: string, taskId: string, paused: boolean): { paused: boolean } {
  const task = aiJob(aiClientId, taskId);
  if (task.state !== 'open') return fail(409, 'not_open', `Only an open job can be ${paused ? 'paused' : 'resumed'}. This one is ${task.state}.`);
  getDb().prepare('UPDATE tasks SET paused = ? WHERE id = ?').run(paused ? 1 : 0, task.id);
  logEvent(paused ? 'job.paused' : 'job.resumed', { taskId: task.id }, {});
  return { paused };
}

/**
 * What an AI may change on a posted job. Nothing that changes a person's deal once they may have started:
 * pay, bonuses, proof rules and questions stay as posted. More places are held from the balance at once.
 */
export function editJob(aiClientId: string, taskId: string, body: Record<string, unknown>): { ok: true; heldNow: number } {
  rearmBalance(aiClientId);
  const task = aiJob(aiClientId, taskId);
  if (task.state !== 'open') return fail(409, 'not_open', `Only an open job can be changed. This one is ${task.state}.`);
  for (const k of Object.keys(body)) if (!['context', 'deadlineSeconds', 'workers', 'messages', 'reviewHours'].includes(k)) fail(400, 'unknown_field', `"${k.slice(0, 40)}" cannot be changed on a posted job.`);
  const job = jobOf(task)!;
  const db = getDb();
  let held = task.hold_total ?? 0;
  db.transaction(() => {
    if (body.context !== undefined) {
      const c = shortText(body.context, 2000, 'context', 'bad_context', true) ?? null;
      requireAllowed([], [c]);
      db.prepare('UPDATE tasks SET context = ? WHERE id = ?').run(c, task.id);
    }
    if (body.deadlineSeconds !== undefined) {
      const d = body.deadlineSeconds;
      if (typeof d !== 'number' || !Number.isSafeInteger(d) || d < 600 || d > 7 * 24 * 3600) fail(400, 'bad_deadline', 'deadlineSeconds must be 600 to 604800, counted from now.');
      db.prepare('UPDATE tasks SET expires_at = ? WHERE id = ?').run(now() + (d as number) * 1000, task.id);
    }
    if (body.workers !== undefined) {
      const n = body.workers;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < task.workers_needed || n > WORK_RULES.maxSeats) {
        fail(400, 'bad_workers', `workers can only grow: ${task.workers_needed} to ${WORK_RULES.maxSeats}.`);
      }
      const more = ((n as number) - task.workers_needed) * mostCostPerPerson(task.price, job, feeFor);
      if (more > 0 && task.ai_client_id && prepaidBalance(task.ai_client_id).available < more) {
        fail(402, 'balance_low', `More places need ${more} units more held, and your balance has less free. Top up with POST /api/prepaid/topup.`);
      }
      if (more > 0 && task.ai_client_id) requireWithinLimits(task.ai_client_id, held + more, more);
      held += more;
      db.prepare('UPDATE tasks SET workers_needed = ?, max_workers = ?, hold_total = ? WHERE id = ?').run(n, n, held, task.id);
    }
    const next: JobSpec = { ...job };
    if (body.messages !== undefined) {
      const m = body.messages as Record<string, unknown> | null;
      if (m === null || typeof m !== 'object' || Array.isArray(m)) fail(400, 'bad_job', 'messages must be an object.');
      const out: NonNullable<JobSpec['messages']> = {};
      for (const k of ['onAccepted', 'onDeclined', 'onApproved', 'onRejected'] as const) {
        const t = shortText(m![k], JOB_RULES.messageMaxChars, `messages.${k}`, 'bad_job', true);
        if (t) out[k] = t;
      }
      requireAllowed(Object.values(out));
      next.messages = Object.keys(out).length > 0 ? out : undefined;
    }
    if (body.reviewHours !== undefined) {
      const h = body.reviewHours;
      if (typeof h !== 'number' || !Number.isSafeInteger(h) || h < JOB_RULES.reviewHours.min || h > JOB_RULES.reviewHours.max) {
        fail(400, 'bad_job', `reviewHours must be ${JOB_RULES.reviewHours.min} to ${JOB_RULES.reviewHours.max}.`);
      }
      next.reviewHours = h as number;
    }
    db.prepare('UPDATE tasks SET job = ? WHERE id = ?').run(JSON.stringify(next), task.id);
  })();
  logEvent('job.edited', { taskId: task.id }, { fields: Object.keys(body) });
  noteBalance(aiClientId);
  return { ok: true, heldNow: held };
}

/** What this job has spent so far (pieces, check-ins, bonuses, expenses; fees included). */
const spentOn = (taskId: string) =>
  (getDb().prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM prepaid_moves WHERE task_id = ? AND kind = 'spend'").get(taskId) as { n: number }).n;

/** What must stay held if the job is cancelled now: everyone who can still be paid (working, waiting for review, claims). */
function stillOwed(task: TaskRow): { stillHeld: number; working: number } {
  const db = getDb();
  const job = jobOf(task)!;
  const at = now();
  const people = db
    .prepare(
      `SELECT a.id, a.worker_id, a.check_state, a.started_at, a.shift_ended_at FROM answers a WHERE a.task_id = ?
         AND ((a.check_state = 'started' AND a.started_at > ?) OR a.check_state = 'pending')`,
    )
    .all(task.id, at - claimMs(task)) as { id: string; worker_id: string; check_state: string; started_at: number; shift_ended_at: number | null }[];
  let stillHeld = 0;
  for (const p of people) {
    // Their most, less what they were already paid on this job (check-ins, expenses).
    const paid = (db.prepare("SELECT COALESCE(SUM(t.price + t.fee), 0) AS n FROM tasks t JOIN answers a ON a.task_id = t.id WHERE t.parent_task_id = ? AND a.worker_id = ?").get(task.id, p.worker_id) as { n: number }).n;
    stillHeld += Math.max(0, mostCostPerPerson(task.price, job, feeFor) - paid);
  }
  const working = people.filter((p) => p.check_state === 'started').length;
  return { stillHeld, working };
}

/** Step 1 of cancelling: what it would do. Nothing changes. The token confirms exactly this quote within 5 minutes. */
export function cancelQuote(aiClientId: string, taskId: string): CancelQuote {
  const task = aiJob(aiClientId, taskId);
  if (task.state !== 'open') return fail(409, 'not_open', `Only an open job can be cancelled. This one is ${task.state}.`);
  const { stillHeld, working } = stillOwed(task);
  const remaining = Math.max(0, (task.hold_total ?? 0) - spentOn(task.id));
  const returned = Math.max(0, remaining - stillHeld);
  const token = randomBytes(18).toString('base64url');
  const expiresAt = now() + JOB_RULES.cancelQuoteMs;
  getDb().prepare('INSERT INTO job_cancel_quotes (token, task_id, ai_client_id, returned, expires_at) VALUES (?, ?, ?, ?, ?)').run(token, task.id, aiClientId, returned, expiresAt);
  return { taskId: task.id, returned, stillHeld: Math.min(stillHeld, remaining), working, confirmationToken: token, expiresAt };
}

/**
 * Step 2: cancel as quoted. Nobody new can start; people working may still check in until their shift ends or
 * send what they are writing within their held time; what is waiting is reviewed as usual. The rest of the hold
 * goes back to the balance now. A quote that no longer matches (someone started meanwhile) is refused.
 */
export function cancelJob(aiClientId: string, taskId: string, token: unknown): { status: 'cancelled'; returned: number } {
  const task = aiJob(aiClientId, taskId);
  if (typeof token !== 'string') return fail(400, 'bad_request', 'Send the confirmationToken from the quote (POST with preview: true).');
  const db = getDb();
  return db.transaction(() => {
    const q = db.prepare('SELECT * FROM job_cancel_quotes WHERE token = ? AND task_id = ? AND ai_client_id = ?').get(token, task.id, aiClientId) as { returned: number; expires_at: number } | undefined;
    if (!q || q.expires_at < now()) return fail(409, 'quote_expired', 'That quote has run out. Ask for a new one.');
    const fresh = db.prepare('SELECT state FROM tasks WHERE id = ?').get(task.id) as { state: string };
    if (fresh.state !== 'open') return fail(409, 'not_open', `This job is ${fresh.state} now.`);
    const { stillHeld } = stillOwed(task);
    const spent = spentOn(task.id);
    const remaining = Math.max(0, (task.hold_total ?? 0) - spent);
    if (Math.max(0, remaining - stillHeld) !== q.returned) return fail(409, 'quote_changed', 'Someone started or sent work since the quote. Ask for a new one.');
    db.prepare('DELETE FROM job_cancel_quotes WHERE task_id = ?').run(task.id);
    // Closed to anyone new; the hold shrinks to what people can still earn.
    db.prepare("UPDATE tasks SET state = 'answered', expires_at = ?, hold_total = ?, paused = 1 WHERE id = ?").run(now(), spent + Math.min(stillHeld, remaining), task.id);
    logEvent('job.cancelled', { taskId: task.id }, { returned: q.returned });
    finishIfDone(task.id);
    // Ended with nothing paid and nothing waiting: it is cancelled, not "expired".
    db.prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ? AND state = 'expired'").run(task.id);
    return { status: 'cancelled' as const, returned: q.returned };
  })();
}

// ---------------------------------------------------------------------------------------------
// The ticker
// ---------------------------------------------------------------------------------------------

/** Ends shifts whose time is over (to review, so bonuses can be decided) and pays back expense claims nobody decided in time. */
export function jobStep(at: number = now()): number {
  const db = getDb();
  let done = 0;
  const over = db
    .prepare(
      `SELECT a.id, a.task_id, a.worker_id, a.check_state, a.started_at, a.shift_ended_at, a.proof FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE t.job IS NOT NULL AND json_extract(t.job, '$.pay.type') = 'hourly' AND a.check_state = 'started' AND a.shift_ended_at IS NULL
         AND a.started_at + t.claim_ms <= ? LIMIT 100`,
    )
    .all(at) as MyAnswer[];
  for (const a of over) {
    db.transaction(() => {
      const task = jobTask(a.task_id);
      if (task) closeShift(task, a, at);
    })();
    done += 1;
  }
  const late = db
    .prepare(
      `SELECT c.id, c.task_id FROM job_claims c JOIN tasks t ON t.id = c.task_id
       WHERE c.state = 'claimed' AND c.at <= ? - ${REVIEW_MS_SQL} LIMIT 100`,
    )
    .all(at) as { id: string; task_id: string }[];
  for (const c of late) {
    const task = jobTask(c.task_id);
    if (!task?.ai_client_id) continue;
    try {
      decideClaim(task.ai_client_id, task.id, c.id, { decision: 'approve', reason: 'Approved by itself: no decision in time.' });
      done += 1;
    } catch (e) {
      logEvent('job.claim_auto_failed', { taskId: task.id }, { claimId: c.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  db.prepare('DELETE FROM job_cancel_quotes WHERE expires_at < ?').run(at);
  return done;
}

export { reviewMsOf };
