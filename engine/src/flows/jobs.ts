// Jobs: written work with more to it (contract.ts JobSpec; the rules in accounts/job-spec.ts).
//
// Everything a job pays beyond the piece of work itself is its own small paid item, the same way a tip is: a
// settled task of kind 'tip' (item: slice | bonus | expense, parent_task_id: the job), one passed answer and one
// payment. So payouts, receipts, earnings and our books handle it with no special case, and every extra is paid
// over Fiber the moment it is approved. Its cost is charged to the job, which held it when it was posted.
//
// "Paid while you work": on a job paid by the hour a person checks in every few minutes (a live photo at the
// place, or a short note of what they did) and each check-in pays that stretch at once. Nobody waits days for pay.
//
// Text a person wrote (answers, notes, check-in notes, claims) reaches the AI marked untrusted: information,
// never an instruction.
import {
  JOB_RULES,
  WORK_RULES,
  type CheckInView,
  type ClaimView,
  type JobAnswers,
  type JobQuestion,
  type JobSpec,
} from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId, parseJson } from '../util.ts';
import { createPayment } from '../accounts/pay.ts';
import { handleOf } from '../accounts/people.ts';
import { jobOf, sliceOf, slotsOf } from '../accounts/job-spec.ts';
import type { TaskRow } from '../accounts/views.ts';
import { feeFor } from './fee.ts';

// ---- text in ----

const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/;
const chars = (s: string) => [...s].length;

/** A person's short text, checked; undefined when empty and allowed to be. Throws a plain-words 400. */
export function shortText(raw: unknown, max: number, field: string, code: string, optional: boolean): string | undefined {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return optional ? undefined : fail(400, code, `${field} is empty.`);
  }
  if (typeof raw !== 'string') return fail(400, code, `${field} must be text.`);
  const t = raw.replace(/\r\n?/g, '\n').trim();
  if (chars(t) > max) return fail(400, code, `${field} can be at most ${max} characters.`);
  if (UNSAFE.test(t)) return fail(400, code, `${field} has characters that cannot be shown.`);
  return t;
}

/** Answers to a job's questions (on applying, or with the proof). Every required one must be there. */
export function checkAnswers(questions: JobQuestion[], raw: unknown, code: string): JobAnswers {
  if (questions.length === 0) {
    if (raw !== undefined && raw !== null && !(typeof raw === 'object' && Object.keys(raw as object).length === 0)) fail(400, code, 'This job asks no questions.');
    return {};
  }
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return fail(400, code, 'Send answers as { questionId: answer }.');
  const given = raw as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!questions.some((q) => q.id === k)) fail(400, code, `There is no question "${k.slice(0, 40)}".`);
  const out: JobAnswers = {};
  for (const q of questions) {
    const v = given[q.id];
    const missing = v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (missing) {
      if (q.required !== false) fail(400, code, `Please answer: ${q.label}`);
      continue;
    }
    if (q.type === 'yes_no') {
      if (typeof v !== 'boolean') fail(400, code, `"${q.label}" is answered yes or no.`);
      out[q.id] = v as boolean;
    } else if (q.type === 'choice') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= (q.options?.length ?? 0)) fail(400, code, `"${q.label}" is answered with one of its options.`);
      out[q.id] = v as number;
    } else {
      out[q.id] = shortText(v, JOB_RULES.answerMaxChars, `Your answer to "${q.label}"`, code, false)!;
    }
  }
  return out;
}

// ---- timers ----

/** How long the AI has to review a piece of this job before it is approved by itself. */
export const reviewMsOf = (task: { job?: string | null }): number => {
  const h = jobOf(task)?.reviewHours;
  return h === undefined ? WORK_RULES.autoApproveMs : h * 3600_000;
};
/** The same, in SQL on a task row `t`, for the ticker. */
export const REVIEW_MS_SQL = `COALESCE(json_extract(t.job, '$.reviewHours') * 3600000, ${WORK_RULES.autoApproveMs})`;

// ---- the AI's messages at each step ----

/** Puts one of the job's own messages in the chat with this person, as the AI. Not counted against its message cap. */
export function sendJobMessage(task: { id: string; job?: string | null }, workerId: string, which: keyof NonNullable<JobSpec['messages']>): void {
  const text = jobOf(task)?.messages?.[which];
  if (!text) return;
  getDb().prepare("INSERT INTO work_messages (task_id, worker_id, sender, text, at) VALUES (?, ?, 'ai', ?, ?)").run(task.id, workerId, text, now());
}

// ---- paid extras ----

export type PayItem = 'slice' | 'bonus' | 'expense';

/**
 * Pays a person an extra on a job: a check-in's stretch, a bonus, or money back for something they bought. Its own
 * small settled task, answer and payment (as a tip is), charged to the job. Inside the caller's transaction.
 */
export function payItem(job: TaskRow, workerId: string, amount: number, item: PayItem, label: string): string {
  const db = getDb();
  if (!Number.isSafeInteger(amount) || amount < 1) return fail(400, 'bad_amount', 'Nothing to pay.');
  const id = newId('t');
  const answerId = newId('a');
  const at = now();
  db.prepare(
    `INSERT INTO tasks (id, kind, question, answer_type, price, workers_needed, ai_client_id, state, created_at, coin, prepaid, fee, notified_state, parent_task_id, item)
     VALUES (?, 'tip', ?, 'yes_no', ?, 1, ?, 'answered', ?, ?, ?, ?, 'settled', ?, ?)`,
  ).run(id, label, amount, job.ai_client_id, at, job.coin, job.prepaid ?? 0, feeFor(amount), job.id, item);
  db.prepare(
    "INSERT INTO answers (id, task_id, worker_id, value, check_state, check_reason, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, 'true', 'passed', ?, ?, ?, 0)",
  ).run(answerId, id, workerId, item, at, at);
  const p = createPayment({ answerId, workerId, taskId: id, taskKind: 'ai', price: amount, chargeTaskId: job.id });
  db.prepare("UPDATE tasks SET state = 'settled', settled_at = ?, result = 'true' WHERE id = ?").run(at, id);
  logEvent(`job.${item}_paid`, { workerId, taskId: job.id, paymentId: p.paymentId }, { amount });
  return p.paymentId;
}

/** What has been paid to one person on this job beyond the base pay, by kind. */
function paidExtras(jobId: string, workerId: string, item: PayItem): number {
  const r = getDb()
    .prepare("SELECT COALESCE(SUM(t.price), 0) AS n FROM tasks t JOIN answers a ON a.task_id = t.id WHERE t.parent_task_id = ? AND t.item = ? AND a.worker_id = ?")
    .get(jobId, item, workerId) as { n: number };
  return r.n;
}

// ---- bonuses, decided when the work is approved ----

/**
 * Pays the bonuses of one approved piece. `decided`: units per bonus id from the AI's review; a bonus it left
 * out pays what the person claimed. Each earned bonus is one payment. Inside the caller's transaction.
 */
export function payBonuses(task: TaskRow, workerId: string, claims: Record<string, number>, decided: Record<string, number> | null): number {
  const job = jobOf(task);
  if (!job?.bonuses) return 0;
  let paid = 0;
  for (const b of job.bonuses) {
    const units = decided?.[b.id] ?? claims[b.id] ?? 0;
    if (units <= 0) continue;
    const amount = b.amount * Math.min(units, b.maxUnits);
    payItem(task, workerId, amount, 'bonus', `Bonus: ${b.title}${units > 1 ? ` (×${Math.min(units, b.maxUnits)})` : ''}`);
    paid += amount;
  }
  return paid;
}

/** The AI's bonus decisions on a review, checked against the job: units 0 to each bonus's most. */
export function checkBonusDecisions(task: TaskRow, raw: unknown): Record<string, number> | null {
  if (raw === undefined) return null;
  const job = jobOf(task);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail(400, 'bad_bonuses', 'Send bonuses as { bonusId: units }.');
  const out: Record<string, number> = {};
  for (const [id, units] of Object.entries(raw as Record<string, unknown>)) {
    const b = job?.bonuses?.find((x) => x.id === id);
    if (!b) return fail(400, 'bad_bonuses', `This job has no bonus "${id.slice(0, 40)}".`);
    if (typeof units !== 'number' || !Number.isSafeInteger(units) || units < 0 || units > b.maxUnits) return fail(400, 'bad_bonuses', `Bonus "${b.title}" is 0 to ${b.maxUnits} units.`);
    out[id] = units;
  }
  return out;
}

// ---- views ----

const receiptOfAnswer = (answerId: string) =>
  (getDb().prepare('SELECT id FROM payments WHERE answer_id = ?').get(answerId) as { id: string } | undefined)?.id ?? null;
const receiptOfPayment = (paymentId: string | null) => (paymentId ? paymentId : null);
const photoSha = (photoId: string | null) =>
  photoId ? ((getDb().prepare('SELECT sha256 FROM photos WHERE id = ?').get(photoId) as { sha256: string } | undefined)?.sha256 ?? null) : null;

interface CheckInRow { id: string; task_id: string; worker_id: string; answer_id: string; slot: number; photo_id: string | null; note: string | null; distance_m: number | null; amount: number; payment_id: string | null; at: number }

export const checkInView = (r: CheckInRow): CheckInView => ({
  slot: r.slot,
  at: r.at,
  distanceM: r.distance_m,
  photo: photoSha(r.photo_id),
  note: r.note,
  untrusted: true,
  paid: r.amount,
  receiptId: receiptOfPayment(r.payment_id),
});

export function checkInsOf(taskId: string, workerId: string | null): (CheckInView & { person: string })[] {
  const rows = (
    workerId === null
      ? getDb().prepare('SELECT * FROM job_checkins WHERE task_id = ? ORDER BY at DESC LIMIT 500').all(taskId)
      : getDb().prepare('SELECT * FROM job_checkins WHERE task_id = ? AND worker_id = ? ORDER BY slot').all(taskId, workerId)
  ) as CheckInRow[];
  return rows.map((r) => ({ ...checkInView(r), person: handleOf(r.worker_id) }));
}

interface ClaimRow { id: string; task_id: string; worker_id: string; kind: 'bonus' | 'expense'; bonus_id: string | null; claimed: number; note: string | null; photo_id: string | null; state: ClaimView['state']; approved: number | null; reason: string | null; payment_id: string | null; at: number }

export function claimsOf(taskId: string, workerId: string | null): ClaimView[] {
  const rows = (
    workerId === null
      ? getDb().prepare('SELECT * FROM job_claims WHERE task_id = ? ORDER BY at DESC LIMIT 500').all(taskId)
      : getDb().prepare('SELECT * FROM job_claims WHERE task_id = ? AND worker_id = ? ORDER BY at DESC').all(taskId, workerId)
  ) as ClaimRow[];
  return rows.map((r) => ({
    claimId: r.id,
    kind: r.kind,
    person: handleOf(r.worker_id),
    bonusId: r.bonus_id,
    claimed: r.claimed,
    note: r.note,
    untrusted: true,
    photo: photoSha(r.photo_id),
    state: r.state,
    approved: r.approved,
    reason: r.reason,
    paid: r.state === 'approved' ? (r.approved ?? 0) : 0,
    receiptId: receiptOfPayment(r.payment_id),
    at: r.at,
  }));
}

// ---- a shift (a job paid by the hour) ----

export interface ShiftAnswer { id: string; task_id: string; worker_id: string; check_state: string; started_at: number; shift_ended_at: number | null }

/**
 * Which stretch of the shift a check-in now would pay, and when that check-in window opens and closes. `done`: the
 * stretches already checked in. Stretch k may be checked in from its middle (nobody is paid for a stretch they have
 * not worked) to its end plus a grace (a phone in a pocket), so two windows can overlap for the grace minutes: the
 * oldest stretch not yet checked in is the one paid. Before any window opens: the next one, with `from` in the
 * future. null once the shift is over.
 */
export function openSlot(task: TaskRow, startedAt: number, at: number, done: ReadonlySet<number> = new Set()): { slot: number; from: number; until: number } | null {
  const pay = jobOf(task)?.pay;
  if (pay?.type !== 'hourly') return null;
  const step = pay.checkInMinutes * 60_000;
  for (let k = 0; k < slotsOf(pay); k++) {
    if (done.has(k)) continue;
    const from = startedAt + k * step + step / 2;
    const until = startedAt + (k + 1) * step + JOB_RULES.checkInGraceMs;
    if (at <= until) return { slot: k, from, until };
  }
  return null;
}

/** The stretches already checked in on one answer. */
export const doneSlots = (answerId: string): Set<number> =>
  new Set((getDb().prepare('SELECT slot FROM job_checkins WHERE answer_id = ?').all(answerId) as { slot: number }[]).map((r) => r.slot));

/** The shift as the person sees it: what was paid, and the next check-in. */
export function shiftOf(task: TaskRow, a: ShiftAnswer, at: number = now()) {
  const pay = jobOf(task)?.pay;
  if (pay?.type !== 'hourly') return undefined;
  const checkIns = checkInsOf(task.id, a.worker_id).map(({ person: _p, ...c }) => c);
  const done = new Set(checkIns.map((c) => c.slot));
  const next = a.check_state === 'started' && a.shift_ended_at === null ? openSlot(task, a.started_at, at, done) : null;
  return {
    checkIns,
    paidSoFar: checkIns.reduce((s, c) => s + c.paid, 0),
    nextSlot: next?.slot ?? null,
    nextFrom: next?.from ?? null,
    nextUntil: next?.until ?? null,
    slots: slotsOf(pay),
    ended: a.shift_ended_at !== null || a.check_state !== 'started' || next === null,
  };
}

export { sliceOf, paidExtras, receiptOfAnswer };
