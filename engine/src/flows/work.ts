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
import { mediaForAnswer } from './media.ts';
import { requireAllowed } from './screen.ts';
import { picksOf } from './job-photos.ts';
import { repeatView } from './repeat.ts';

const repeatPart = (aiClientId: string, taskId: string) => {
  const r = repeatView(aiClientId, taskId);
  return r ? { repeat: r } : {};
};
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
import { applicantProfile, handleOf, isBlockedBy } from '../accounts/people.ts';
import { photoForAnswer } from '../accounts/photos.ts';
import { placeOf, requireNear } from '../accounts/position.ts';
import { PHOTO_CLAIM_MS } from '../accounts/tasks.ts';
import type { TaskRow } from '../accounts/views.ts';
import { emitEvent } from './events-feed.ts';
import { chargeForPayment } from './prepaid.ts';
import { claimMs, placesHeld } from '../accounts/tasks.ts';
import { jobOf } from '../accounts/job-spec.ts';
import { latestAsk, moreTimeOf } from './more-time.ts';
import { checkAnswers, checkBonusDecisions, checkInsOf, claimsOf, shiftOf, payBonuses, REVIEW_MS_SQL, reviewMsOf, sendJobMessage, shortText } from './jobs.ts';
import { JOB_RULES, type JobAnswers, type JobSpec } from '../contract.ts';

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
  proof?: string | null;
  shift_ended_at?: number | null;
}

/** A job's proof as stored with the answer (its photos point at the answer). */
interface StoredProof { recording?: string | null; link: string | null; checklist: Record<string, { done: boolean; note?: string }>; answers: JobAnswers; bonusClaims: Record<string, number> }

const HTTP_URL = /^https?:\/\/[^\s]{3,}$/i;

/** A job's proof as the person sent it, checked against what the job asks. Returns it and the photos it uses. */
function checkProof(job: JobSpec, w: WorkerRow, task: TaskRow, raw: unknown, legacyPhotoId: unknown): { proof: StoredProof; photos: { id: string }[] } {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) return fail(400, 'bad_job_proof', 'Send proof as an object.');
  const b = (raw ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['recordingId', 'photoIds', 'link', 'checklist', 'answers', 'bonusClaims'].includes(k)) fail(400, 'bad_job_proof', `Unknown field "proof.${k.slice(0, 40)}".`);
  const want = job.proof ?? {};
  // Photos: the job's way (a list), or the plain photoId of a one-photo task.
  let ids: unknown = b.photoIds;
  if (ids === undefined && legacyPhotoId !== undefined) ids = [legacyPhotoId];
  const photos: { id: string }[] = [];
  if (want.photos) {
    const list = ids === undefined ? [] : ids;
    if (!Array.isArray(list)) return fail(400, 'bad_job_proof', 'proof.photoIds must be a list.');
    if (list.length < want.photos.min || list.length > want.photos.max) {
      return fail(400, want.photos.min > 0 && list.length === 0 ? 'photo_needed' : 'bad_job_proof', `This job takes ${want.photos.min === want.photos.max ? want.photos.min : `${want.photos.min} to ${want.photos.max}`} photo${want.photos.max === 1 ? '' : 's'}.`);
    }
    if (new Set(list).size !== list.length) return fail(400, 'bad_job_proof', 'The same photo is in the list twice.');
    for (const id of list) photos.push(photoForAnswer(id, w.id, task.id));
  } else if (ids !== undefined) return fail(400, 'no_photo_needed', 'This job does not take photos with the work.');
  let recording: string | null = null;
  if (want.recording) recording = mediaForAnswer(b.recordingId, w.id, task.id);
  else if (b.recordingId !== undefined) return fail(400, 'bad_job_proof', 'This job takes no recording.');
  let link: string | null = null;
  if (want.link) {
    const l = shortText(b.link, 500, 'The link', 'bad_job_proof', false)!;
    if (!HTTP_URL.test(l)) return fail(400, 'bad_job_proof', 'The link must start with https:// (or http://).');
    link = l;
  } else if (b.link !== undefined) return fail(400, 'bad_job_proof', 'This job takes no link.');
  const checklist: StoredProof['checklist'] = {};
  if (want.checklist) {
    const given = b.checklist;
    if (given === null || typeof given !== 'object' || Array.isArray(given)) return fail(400, 'bad_job_proof', 'Tick off each step of the checklist.');
    for (const k of Object.keys(given as object)) if (!want.checklist.some((s) => s.id === k)) fail(400, 'bad_job_proof', `There is no step "${k.slice(0, 40)}".`);
    for (const step of want.checklist) {
      const v = (given as Record<string, unknown>)[step.id];
      if (v === null || typeof v !== 'object' || typeof (v as { done?: unknown }).done !== 'boolean') return fail(400, 'bad_job_proof', `Say whether you did: ${step.title}`);
      const note = shortText((v as { note?: unknown }).note, JOB_RULES.answerMaxChars, `Your note on "${step.title}"`, 'bad_job_proof', true);
      checklist[step.id] = { done: (v as { done: boolean }).done, ...(note ? { note } : {}) };
    }
  } else if (b.checklist !== undefined) return fail(400, 'bad_job_proof', 'This job has no checklist.');
  const answers = checkAnswers(want.questions ?? [], b.answers, 'bad_job_proof');
  const bonusClaims: Record<string, number> = {};
  if (b.bonusClaims !== undefined) {
    if (b.bonusClaims === null || typeof b.bonusClaims !== 'object' || Array.isArray(b.bonusClaims)) return fail(400, 'bad_job_proof', 'Send bonusClaims as { bonusId: units }.');
    for (const [id, units] of Object.entries(b.bonusClaims as Record<string, unknown>)) {
      const bonus = job.bonuses?.find((x) => x.id === id);
      if (!bonus) return fail(400, 'bad_job_proof', `This job has no bonus "${id.slice(0, 40)}".`);
      if (typeof units !== 'number' || !Number.isSafeInteger(units) || units < 0 || units > bonus.maxUnits) return fail(400, 'bad_job_proof', `"${bonus.title}" can be claimed 0 to ${bonus.maxUnits} times.`);
      if (units > 0) bonusClaims[id] = units;
    }
  }
  return { proof: { recording, link, checklist, answers, bonusClaims }, photos };
}

/** Does a job's piece need text at all? Not when the proof says it all (photos, link, checklist) or it is a shift's report. */
const textOptional = (job: JobSpec | null): boolean =>
  job !== null && (job.pay?.type === 'hourly' || (job.proof?.photos?.min ?? 0) > 0 || job.proof?.link === true || job.proof?.recording !== undefined || (job.proof?.checklist?.length ?? 0) > 0);

function stateOf(a: WorkAnswer, disputed: boolean): WorkSubmissionView['state'] {
  if (a.check_state === 'passed') return 'approved';
  // A rewrite the person has opened and is writing: still the redo the AI asked for, until they send it.
  if (a.check_state === 'started') return 'redo';
  if (a.check_state === 'pending') return a.check_reason === REDO ? 'redo' : 'review';
  return disputed ? 'disputed' : 'rejected';
}

/** Time added to this piece's deadline by approved asks for more time: their start moved forward by that much. */
const extendedMs = (answerId: string): number =>
  (getDb().prepare('SELECT extended_ms FROM answers WHERE id = ?').get(answerId) as { extended_ms: number } | undefined)?.extended_ms ?? 0;

// ---- a person submits ----

/** Called by submitAnswer for a text task. The answer row exists and is 'started'. */
export function submitWork(w: WorkerRow, task: TaskRow, answerId: string, startedAt: number, body: Record<string, unknown>) {
  requireTextTasks();
  const job = jobOf(task);
  const text = textOptional(job) && (body.value === undefined || body.value === null || (typeof body.value === 'string' && body.value.trim() === ''))
    ? ''
    : cleanText(body.value, WORK_RULES.textMaxChars, 'Your text', 'bad_answer');
  const checked = job ? checkProof(job, w, task, body.proof, body.photoId) : null;
  if (!job && body.proof !== undefined) return fail(400, 'bad_job_proof', 'This task takes no proof besides the text.');
  if (!job && task.photo !== 1 && body.photoId !== undefined) return fail(400, 'no_photo_needed', 'This task does not take a photo.');
  const photo = !job && task.photo === 1 ? photoForAnswer(body.photoId, w.id, task.id) : null;
  // A shift's report can be sent after leaving the place: each check-in was already checked there.
  const place = job?.pay?.type === 'hourly' ? null : placeOf(task);
  const distance = place ? requireNear(w.id, place) : null;
  const at = now();
  // Counted from when they really opened it: time added on request moved started_at forward.
  if (at - startedAt + extendedMs(answerId) < MIN_WRITE_MS) return fail(409, 'too_fast', textOptional(job) ? 'That was very quick. Read the task again before you send it.' : 'Please read the task and write your answer yourself.');
  const db = getDb();
  // A rewrite past its day is closed, even in the minute before workStep marks it so: the same rule as workStep.
  const mine = db.prepare('SELECT check_reason, reviewed_at FROM answers WHERE id = ?').get(answerId) as { check_reason: string | null; reviewed_at: number | null } | undefined;
  if (mine?.check_reason === REDO && mine.reviewed_at !== null && !rewriteStillOpen(mine.reviewed_at, startedAt, at)) {
    return fail(409, 'redo_closed', 'No new version came within a day of the request, so this rewrite is closed. Copy your text if you want to keep it.');
  }
  // Held time ran out and others filled every place meanwhile: taking this too would pay one place twice.
  const held = claimMs(task);
  if (at - startedAt >= held) {
    const c = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state IN ('pending', 'passed')
              AND COALESCE(check_reason, '') != '${DISPUTE_PAID}') AS taken,
           (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state = 'started' AND (started_at > @cut OR check_reason = '${REDO}')) AS writing`,
      )
      .get({ t: task.id, w: w.id, cut: at - held }) as { taken: number; writing: number };
    if (c.taken + c.writing >= task.workers_needed) {
      return fail(409, 'place_taken', 'Your held time ran out and someone else took this place meanwhile. Copy your text if you want to keep it.');
    }
  }
  db.transaction(() => {
    for (const ph of photo ? [photo] : (checked?.photos ?? [])) {
      const used = db.prepare('UPDATE photos SET answer_id = ? WHERE id = ? AND answer_id IS NULL AND data IS NOT NULL').run(answerId, ph.id);
      if (used.changes !== 1) fail(409, 'photo_used', 'That photo was already used for an answer.');
    }
    db.prepare(
      "UPDATE answers SET value = ?, check_state = 'pending', check_reason = ?, submitted_at = ?, duration_ms = ?, photo_id = COALESCE(?, photo_id), distance_m = ?, review_note = NULL, proof = COALESCE(?, proof), shift_ended_at = CASE WHEN ? THEN COALESCE(shift_ended_at, ?) ELSE shift_ended_at END WHERE id = ?",
    ).run(JSON.stringify(text), REVIEW, at, Math.max(0, at - startedAt + extendedMs(answerId)), photo?.id ?? checked?.photos[0]?.id ?? null, distance, checked ? JSON.stringify(checked.proof) : null, job?.pay?.type === 'hourly' ? 1 : 0, at, answerId);
  })();
  logEvent('work.submitted', { workerId: w.id, taskId: task.id }, { chars: chars(text) });
  if (task.ai_client_id) emitEvent(task.ai_client_id, 'work.submitted', task.id);
  return {
    answerId,
    check: 'pending' as const,
    reason: `Sent. The AI reads it and pays when it approves, or it is approved by itself after ${reviewMsOf(task) / 3600_000} hours.`,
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
  // The photos sent with the work: a check-in's photo or a receipt hangs on the same answer but is listed with
  // its check-in or claim, never as proof of the work.
  const photosOf = db.prepare(
    `SELECT sha256 FROM photos p WHERE p.answer_id = ?
       AND NOT EXISTS (SELECT 1 FROM job_claims c WHERE c.photo_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM job_checkins k WHERE k.photo_id = p.id)
     ORDER BY p.created_at`,
  );
  const job = jobOf(task);
  const reviewMs = reviewMsOf(task);
  const submissions = rows.map((a): WorkSubmissionView => {
    const state = stateOf(a, disputed.has(a.id));
    const stored = job ? parseJson<StoredProof>(a.proof ?? null) : null;
    return {
      submissionId: a.id,
      person: handleOf(a.worker_id),
      text: parseJson<string>(a.value) ?? '',
      untrusted: true,
      photo: a.photo_id ? ((photo.get(a.photo_id) as { sha256: string } | undefined)?.sha256 ?? null) : null,
      state,
      note: a.review_note,
      submittedAt: a.submitted_at ?? a.started_at,
      autoApproveAt: state === 'review' && a.submitted_at ? a.submitted_at + reviewMs : null,
      receiptId: (receipt.get(a.id) as { id: string } | undefined)?.id ?? null,
      ...(job
        ? {
            proof: {
              photos: (photosOf.all(a.id) as { sha256: string }[]).map((p) => p.sha256),
              recording: stored?.recording ?? null,
              link: stored?.link ?? null,
              checklist: stored?.checklist ?? {},
              answers: stored?.answers ?? {},
              bonusClaims: stored?.bonusClaims ?? {},
            },
          }
        : {}),
    };
  });
  const applications = (db.prepare('SELECT * FROM work_applications WHERE task_id = ? ORDER BY at').all(taskId) as { id: string; worker_id: string; pitch: string; state: string; at: number; answers: string | null }[]).map(
    (r): ApplicationView => ({
      applicationId: r.id,
      person: handleOf(r.worker_id),
      pitch: r.pitch,
      untrusted: true,
      state: r.state as ApplicationView['state'],
      at: r.at,
      ...(r.answers ? { answers: parseJson<JobAnswers>(r.answers) ?? {} } : {}),
      profile: applicantProfile(aiClientId, r.worker_id),
    }),
  );
  if (!job) return { seats: task.workers_needed, submissions, applications };
  const working = (
    db
      .prepare("SELECT worker_id, started_at - extended_ms AS started_at FROM answers WHERE task_id = ? AND check_state = 'started' AND shift_ended_at IS NULL AND started_at > ? ORDER BY started_at")
      .all(taskId, now() - claimMs(task)) as { worker_id: string; started_at: number }[]
  ).map((r) => ({ person: handleOf(r.worker_id), startedAt: r.started_at, shift: job.pay?.type === 'hourly' }));
  return { seats: task.workers_needed, submissions, applications, checkIns: checkInsOf(taskId, null), claims: claimsOf(taskId, null), paused: task.paused === 1, working, moreTime: moreTimeOf(taskId), photoPicks: picksOf(taskId), ...repeatPart(aiClientId, taskId) };
}

/**
 * Pays one piece of work: passed, a payment, and the prepaid balance charged even if the task closed meanwhile.
 * A job also pays its bonuses (the AI's decisions, else what the person claimed; never on a team-paid dispute),
 * and a shift's base pay was already paid at each check-in, so it has no payment of its own here. Returns the
 * payment id, or null for a shift report with no base pay.
 */
function approve(task: TaskRow, a: WorkAnswer, by: 'ai' | 'auto' | 'team', decided: Record<string, number> | null = null): string | null {
  const db = getDb();
  const at = now();
  // Never more paid places than the AI asked (and held) for. A dispute our team pays is held on its own.
  if (by !== 'team') {
    const { passed } = db.prepare(`SELECT COUNT(*) AS passed FROM answers WHERE task_id = ? AND ${SEAT_PAID}`).get(task.id) as { passed: number };
    if (passed >= task.workers_needed) return fail(409, 'places_full', 'Every place on this task is already paid.');
  }
  // A paid dispute is marked as such: it takes nobody's place, so the person now in the freed place can still be paid.
  db.prepare("UPDATE answers SET check_state = 'passed', check_reason = ?, reviewed_at = ? WHERE id = ?").run(by === 'team' ? DISPUTE_PAID : null, at, a.id);
  const job = jobOf(task);
  let paymentId: string | null = null;
  if (job?.pay?.type !== 'hourly') {
    const p = createPayment({ answerId: a.id, workerId: a.worker_id, taskId: task.id, taskKind: 'ai', price: task.price });
    // createPayment charges a prepaid key only while the task runs; approved work is always the AI's to pay.
    const charged = db.prepare("SELECT 1 FROM prepaid_moves WHERE payment_id = ? AND kind = 'spend'").get(p.paymentId);
    if (!charged && task.prepaid === 1 && task.ai_client_id) {
      chargeForPayment({ aiClientId: task.ai_client_id, taskId: task.id, paymentId: p.paymentId, amount: task.price + (task.fee ?? 0), coin: task.coin });
    }
    paymentId = p.paymentId;
  }
  if (job && by !== 'team') {
    const claims = parseJson<StoredProof>(a.proof ?? null)?.bonusClaims ?? {};
    payBonuses(task, a.worker_id, claims, decided);
    sendJobMessage(task, a.worker_id, 'onApproved');
  }
  logEvent('work.approved', { workerId: a.worker_id, taskId: task.id, ...(paymentId ? { paymentId } : {}) }, { by });
  return paymentId;
}

export function review(aiClientId: string, taskId: string, body: Record<string, unknown>): WorkSubmissionView {
  requireTextTasks();
  const task = workTask(taskId, aiClientId);
  if (typeof body.submissionId !== 'string') return fail(400, 'bad_submission', 'Send submissionId from GET /api/ask/:id/work.');
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'redo' && decision !== 'reject') return fail(400, 'bad_decision', 'decision must be approve, redo or reject.');
  const note = decision === 'approve' ? null : cleanText(body.note, WORK_RULES.noteMaxChars, 'note', 'bad_note');
  if (note !== null) requireAllowed([note]);
  const decided = decision === 'approve' ? checkBonusDecisions(task, body.bonuses) : body.bonuses === undefined ? null : fail(400, 'bad_bonuses', 'Bonuses are decided when you approve.');
  const db = getDb();
  db.transaction(() => {
    const a = answerRow(body.submissionId as string, task.id);
    if (!a || a.check_state !== 'pending' || a.check_reason !== REVIEW) fail(409, 'not_in_review', 'That piece is not waiting for your review.');
    const at = now();
    if (decision === 'approve') approve(task, a!, 'ai', decided);
    else if (decision === 'redo') {
      if (a!.redone === 1) fail(409, 'redo_used', 'You already asked for one redo of this piece. Approve or reject it.');
      db.prepare('UPDATE answers SET check_reason = ?, review_note = ?, reviewed_at = ?, redone = 1, redo_note = ?, first_text = value WHERE id = ?').run(REDO, note, at, note, a!.id);
      logEvent('work.redo', { workerId: a!.worker_id, taskId: task.id });
    } else {
      db.prepare("UPDATE answers SET check_state = 'failed', check_reason = ?, review_note = ?, reviewed_at = ? WHERE id = ?").run(REJECTED, note, at, a!.id);
      sendJobMessage(task, a!.worker_id, 'onRejected');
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
      `SELECT SUM(${SEAT_PAID}) AS seats, SUM(check_state = 'passed') AS passed,
              -- a job's money-back claims wait for the AI too: the job holds their pay until they are decided
              SUM(check_state = 'pending') + (SELECT COUNT(*) FROM job_claims c WHERE c.task_id = @t AND c.state = 'claimed') AS waiting,
              SUM(check_state = 'started' AND (started_at > @cut OR check_reason = '${REDO}')) AS writing FROM answers WHERE task_id = @t`,
    )
    .get({ cut: now() - claimMs(t), t: taskId }) as { seats: number | null; passed: number | null; waiting: number | null; writing: number | null };
  const passed = c.passed ?? 0;
  const timeUp = t.expires_at !== null && t.expires_at <= now();
  // Someone still writing inside their held time may still send it (accounts/tasks.ts answerAfterClose); a rewrite
  // the AI asked for stays open until it is sent or its day runs out (workStep).
  if ((c.seats ?? 0) >= t.workers_needed || (timeUp && (c.waiting ?? 0) === 0 && (c.writing ?? 0) === 0)) {
    // A job that paid people along the way (check-ins, money back) did its work even with no piece approved.
    const extras = (db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_task_id = ?').get(taskId) as { n: number }).n;
    const state = passed > 0 || extras > 0 ? 'settled' : 'expired';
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
         AND ((a.check_state = 'pending' AND ((a.check_reason = '${REVIEW}' AND a.submitted_at <= @at - ${REVIEW_MS_SQL}) OR (a.check_reason = '${REDO}' AND a.reviewed_at <= @cut)))
           -- a rewrite opened but never sent: its day runs out too, unless they are writing it right now (and never
           -- later than one held time past the day, however often it is reopened)
           OR (a.check_state = 'started' AND a.check_reason = '${REDO}' AND a.reviewed_at <= @cut AND (a.started_at <= @writing OR a.reviewed_at <= @hard)))
       LIMIT 100`,
    )
    .all({ at, cut: at - WORK_RULES.autoApproveMs, writing: at - PHOTO_CLAIM_MS, hard: at - WORK_RULES.autoApproveMs - PHOTO_CLAIM_MS }) as (WorkAnswer & { tid: string })[];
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
  // A place freed by a reject, a rewrite that ran out, a shift ended with nothing done or a held time that ran
  // out: the next standby person moves up.
  const standby = db
    .prepare(
      `SELECT DISTINCT ap.task_id FROM work_applications ap JOIN tasks t ON t.id = ap.task_id
       WHERE ap.state = 'standby' AND t.state = 'open' AND t.apply_first = 1 AND t.paused = 0 AND (t.expires_at IS NULL OR t.expires_at > ?)
       LIMIT 100`,
    )
    .all(at) as { task_id: string }[];
  for (const s of standby) promoteStandby(s.task_id, at);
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

/**
 * One photo a person sent on this AI's job (proof, a check-in, a receipt), by its SHA-256 as the work view lists
 * it. Only photos already used with work or a claim: a photo still on someone's phone screen is not the AI's.
 */
export function jobPhotoBySha(aiClientId: string, taskId: string, sha: string): { bytes: Buffer; sha256: string } | 'gone' | null {
  workTask(taskId, aiClientId);
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  const ph = getDb().prepare('SELECT sha256, data FROM photos WHERE task_id = ? AND sha256 = ? AND answer_id IS NOT NULL').get(taskId, sha) as { sha256: string; data: Buffer | null } | undefined;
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
  const db = getDb();
  const t = db.prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai' AND answer_type = 'text' AND apply_first = 1 AND state = 'open'").get(taskId) as TaskRow | undefined;
  if (!t || (t.expires_at !== null && t.expires_at <= now())) return fail(404, 'no_task', 'That task is not taking applications.');
  if (t.paused === 1) return fail(409, 'job_paused', 'This job is paused and takes nobody new right now.');
  if ((t as { hidden?: number }).hidden === 1 || db.prepare('SELECT 1 FROM task_reports WHERE task_id = ? AND worker_id = ?').get(taskId, w.id)) {
    return fail(404, 'no_task', 'That task is not taking applications.');
  }
  if (t.ai_client_id !== null && isBlockedBy(t.ai_client_id, w.id)) return fail(409, 'not_for_you', 'This task is not open to you.');
  const questions = jobOf(t)?.applyQuestions ?? [];
  // With questions to answer, a note of one's own is optional.
  const pitch = questions.length > 0 ? (shortText(body.pitch, WORK_RULES.noteMaxChars, 'Your note', 'bad_pitch', true) ?? '') : cleanText(body.pitch, WORK_RULES.noteMaxChars, 'Your note', 'bad_pitch');
  const answers = checkAnswers(questions, body.answers, 'bad_answers');
  if (t.language !== null && !(parseJson<string[]>(w.languages) ?? []).includes(t.language)) return fail(409, 'not_your_language', 'This task is for speakers of another language.');
  const id = newId('ap');
  const done = db
    .prepare('INSERT OR IGNORE INTO work_applications (id, task_id, worker_id, pitch, at, answers) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, taskId, w.id, pitch, now(), questions.length > 0 ? JSON.stringify(answers) : null);
  if (done.changes === 0) return fail(409, 'already_applied', 'You already applied.');
  logEvent('work.applied', { workerId: w.id, taskId });
  if (t.ai_client_id) emitEvent(t.ai_client_id, 'work.application', taskId);
  return { applicationId: id };
}

/** What the AI may decide on an application, from the state it is in. */
const DECISIONS: Record<string, readonly string[]> = {
  waiting: ['accept', 'standby', 'decline'],
  standby: ['accept', 'decline'],
  // Picked but not started yet: the AI may take the place back and give it to someone else (a standby moves up).
  accepted: ['remove'],
};
const STANDBY_MOVED_UP = 'A place opened up on this task and it is yours now: you can start.';
const REMOVED = 'The AI gave this place to someone else before you started. Nothing is lost: you had not started.';

export function decideApplication(aiClientId: string, taskId: string, applicationId: string, body: Record<string, unknown>): ApplicationView {
  requireTextTasks();
  const task = workTask(taskId, aiClientId);
  const d = body.decision;
  if (d !== 'accept' && d !== 'standby' && d !== 'decline' && d !== 'remove') return fail(400, 'bad_decision', 'decision must be accept, standby, decline or remove.');
  const db = getDb();
  db.transaction(() => {
    const ap = db.prepare('SELECT * FROM work_applications WHERE id = ? AND task_id = ?').get(applicationId, taskId) as { worker_id: string; state: string } | undefined;
    if (!ap) fail(404, 'not_found', 'No application with that id.');
    if (!(DECISIONS[ap!.state] ?? []).includes(d)) fail(409, 'bad_state', `An application that is ${ap!.state} cannot be given "${d}".`);
    if (d === 'remove' && db.prepare('SELECT 1 FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, ap!.worker_id)) {
      fail(409, 'already_started', 'They already started: review what they send instead.');
    }
    // A backup waits for a place to free. While one is free already, pick them or leave them waiting.
    if (d === 'standby' && freePlaces(task, now()) > 0) fail(409, 'place_free', 'A place is free right now: pick them, or leave them waiting. Keep backups once every place is taken.');
    const state = d === 'accept' ? 'accepted' : d === 'standby' ? 'standby' : d === 'decline' ? 'declined' : 'removed';
    db.prepare('UPDATE work_applications SET state = ?, decided_at = ? WHERE id = ?').run(state, now(), applicationId);
    if (d === 'accept') db.prepare('INSERT OR IGNORE INTO task_invites (task_id, worker_id) VALUES (?, ?)').run(taskId, ap!.worker_id);
    if (d === 'remove') {
      db.prepare('DELETE FROM task_invites WHERE task_id = ? AND worker_id = ?').run(taskId, ap!.worker_id);
      db.prepare("INSERT INTO work_messages (task_id, worker_id, sender, text, at) VALUES (?, ?, 'ai', ?, ?)").run(taskId, ap!.worker_id, REMOVED, now());
    }
    if (d === 'accept') sendJobMessage(task, ap!.worker_id, 'onAccepted');
    if (d === 'decline') sendJobMessage(task, ap!.worker_id, 'onDeclined');
    logEvent(`work.application_${state}`, { workerId: ap!.worker_id, taskId });
  })();
  if (d === 'remove') promoteStandby(taskId);
  return workOf(aiClientId, taskId).applications.find((a) => a.applicationId === applicationId)!;
}

/**
 * Places on an apply-first task that nobody holds: not taken by work in progress, sent or paid, and not promised to
 * someone picked who has not started yet. A standby person moves up into each, first picked first.
 */
function freePlaces(t: TaskRow, at: number): number {
  // Someone picked who has not started yet is promised a place too.
  const { promised } = getDb()
    .prepare(
      `SELECT COUNT(*) AS promised FROM work_applications ap WHERE ap.task_id = ? AND ap.state = 'accepted'
         AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = ap.task_id AND a.worker_id = ap.worker_id)`,
    )
    .get(t.id) as { promised: number };
  return t.workers_needed - placesHeld(t, at) - promised;
}

export function promoteStandby(taskId: string, at: number = now()): number {
  const db = getDb();
  return db.transaction(() => {
    const t = db.prepare("SELECT * FROM tasks WHERE id = ? AND apply_first = 1 AND state = 'open'").get(taskId) as TaskRow | undefined;
    if (!t || t.paused === 1 || (t.expires_at !== null && t.expires_at <= at)) return 0;
    const free = freePlaces(t, at);
    if (free <= 0) return 0;
    const next = db
      .prepare("SELECT id, worker_id FROM work_applications WHERE task_id = ? AND state = 'standby' ORDER BY decided_at, rowid LIMIT ?")
      .all(taskId, free) as { id: string; worker_id: string }[];
    for (const ap of next) {
      db.prepare("UPDATE work_applications SET state = 'accepted', decided_at = ? WHERE id = ? AND state = 'standby'").run(at, ap.id);
      db.prepare('INSERT OR IGNORE INTO task_invites (task_id, worker_id) VALUES (?, ?)').run(taskId, ap.worker_id);
      db.prepare("INSERT INTO work_messages (task_id, worker_id, sender, text, at) VALUES (?, ?, 'ai', ?, ?)").run(taskId, ap.worker_id, STANDBY_MOVED_UP, at);
      // The AI's own words for someone picked (often the instructions), as a direct pick sends them.
      sendJobMessage(t, ap.worker_id, 'onAccepted');
      logEvent('work.standby_moved_up', { workerId: ap.worker_id, taskId });
    }
    if (next.length > 0 && t.ai_client_id) emitEvent(t.ai_client_id, 'work.standby_moved_up', taskId);
    return next.length;
  })();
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

export function workerOfHandle(handle: unknown): string {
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
  if (typeof body.text === 'string') requireAllowed([body.text]);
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

/** A job's own parts of a person's work: the shift so far, and what they claimed. */
function jobExtrasFor(taskId: string, a: WorkAnswer, workerId: string): Pick<MyWorkView, 'shift' | 'claims' | 'sendBy' | 'moreTime'> {
  const task = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow;
  const shift = shiftOf(task, { id: a.id, task_id: taskId, worker_id: workerId, check_state: a.check_state, started_at: a.started_at, shift_ended_at: a.shift_ended_at ?? null });
  const claims = claimsOf(taskId, workerId);
  // A fixed-pay piece being written: its deadline, and their latest ask for more time.
  const writing = !shift && a.check_state === 'started' && a.check_reason !== REDO;
  return {
    ...(shift ? { shift } : {}),
    ...(claims.length > 0 ? { claims } : {}),
    ...(writing ? { sendBy: a.started_at + claimMs(task), moreTime: latestAsk(a.id) } : {}),
  };
}

export function myWork(w: WorkerRow): MyWorkRes {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.*, t.question, t.price, t.job, t.claim_ms, (SELECT id FROM payments p WHERE p.answer_id = a.id) AS receipt,
              d.state AS dispute_state, d.decided_note AS dispute_note
       FROM answers a JOIN tasks t ON t.id = a.task_id LEFT JOIN work_disputes d ON d.answer_id = a.id
       WHERE a.worker_id = ? AND t.answer_type = 'text'
         -- a first draft never sent, on a task that has ended, is nothing to show: it was never work
         AND NOT (a.check_state = 'started' AND COALESCE(a.check_reason, '') != '${REDO}' AND t.state NOT IN ('open', 'answered'))
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 50`,
    )
    .all(w.id) as (WorkAnswer & { question: string; price: number; job: string | null; claim_ms: number | null; receipt: string | null; dispute_state: 'open' | 'paid' | 'kept' | null; dispute_note: string | null })[];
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
      ...(a.job ? jobExtrasFor(a.task_id, a, w.id) : {}),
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
      state:
        ap.task_state !== 'open'
          ? ap.state === 'accepted' ? 'ended' : 'declined'
          : ap.state === 'waiting' ? 'applied' : ap.state === 'removed' ? 'declined' : (ap.state as 'accepted' | 'declined' | 'standby'),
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
