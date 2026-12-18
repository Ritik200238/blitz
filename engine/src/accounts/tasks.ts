// The worker's task list, starting a task, and answering it.
// The rules themselves are pure functions in ../checks; this file loads rows, applies a rule,
// and stores the outcome in one transaction (better-sqlite3 is synchronous, so nothing can slip in between).
import { jobOf, sliceOf } from './job-spec.ts';
import { isMember } from './group.ts';
import { formatProblem, type AnswerFormat, COINS, CONFIDENCE_RULES, PANEL_RULES, PHOTO_RULES, WORK_RULES, SCREEN_OUT_MAX_PER_DAY, TOO_FAST, TRUST_LEVELS, type AnswerRes, type CoinId, type AnswerValue, type CheckResult, type ConfidenceStep, type StartRes, type TasksRes } from '../contract.ts';
import { decideAgreement, hasFreeSlot } from '../checks/agreement.ts';
import { classCount, decideConfidence, decideConfidenceAtDeadline, type ConfidenceDecision } from '../checks/confidence.ts';
import { gradeHiddenCheck, sameAnswer } from '../checks/hidden.ts';
import { mixTaskList } from '../checks/mix.ts';
import { validateAnswer } from '../checks/validate.ts';
import { panelDone } from '../checks/panel.ts';
import { config } from '../config.ts';
import { DISPUTE_PAID_REASON, REDO_REASON, REJECTED_REASON, requireTextTasks, startRedo, submitWork, textTasksOn } from '../flows/work.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, isPaused, type WorkerRow } from '../session.ts';
import { newId, newToken, parseJson, sha256Hex } from '../util.ts';
import { levelOfWorker, mayTakePhotoTasks } from './levels.ts';
import { kindOfTask, skillsFor, TOO_FAST_REASON, usualSkill } from './skills.ts';
import { createPayment } from './pay.ts';
import { syncedRecently } from './presence.ts';
import { spareRoom } from '../flows/payline-room.ts';
import { PAY } from '../coin.ts';
import { invoiceRequestFor, SCREENED_OUT, taskView, workerLanguages, type TaskRow } from './views.ts';
import { photoForAnswer } from './photos.ts';
import { shortText } from '../flows/jobs.ts';
import { distanceM, isInside, placeOf, positionOf, requireNear, roundDistance } from './position.ts';

/**
 * Starting a task holds a place on it for this long. It is not a deadline for the worker (there
 * are no timers): it only decides when someone else may be shown a task that was opened and left.
 */
export const START_CLAIM_MS = 5 * 60_000;
/** A photo task may mean walking somewhere, so its place is held longer. (our choice) */
export const PHOTO_CLAIM_MS = 15 * 60_000;
/** Written work takes minutes to write: its place is held as long as a photo task's. */
/** A job sets its own (a shift lasts its hours; a fixed-pay job its send-within time). */
export const claimMs = (t: { photo: number; answer_type?: string; claim_ms?: number | null }) =>
  t.claim_ms ?? (t.photo === 1 || t.answer_type === 'text' ? PHOTO_CLAIM_MS : START_CLAIM_MS);
/** The oldest start time that still holds a place, per task row `t`, in SQL (@now, @photoMs, @startMs). */
const CUTOFF = "(@now - COALESCE(t.claim_ms, CASE WHEN t.photo = 1 OR t.answer_type = 'text' THEN @photoMs ELSE @startMs END))";

export const BLOCKED_MESSAGE =
  'Too many of your answers to tasks with a known right answer were wrong, so new tasks are stopped for this wallet. Money you already earned is still yours.';

/** Stored in answers.check_reason (short codes); the worker sees the sentence. */
// The wording for a wrong hidden check must not say it was a hidden check: that would teach a worker which
// tasks to take care over.
const REASON_TEXT: Record<string, string> = {
  wrong_known_answer: 'Your answer did not pass our check, so it is not paid.',
  disagreed: 'Most people gave a different answer to this task, so it is not paid.',
  no_agreement: 'People gave too many different answers to this task, so nobody is paid for it.',
  [TOO_FAST_REASON]: 'That answer came faster than the task can be read, so it does not count and is not paid. Please read each task before you answer.',
  [SCREENED_OUT]: 'This task closed while you were on it, so your answer is not used. You get a small fee for your time.',
};
export const TOO_FAST_BLOCK_MESSAGE =
  'Too many of your answers came faster than the tasks can be read, so your account is paused. Write to us if you think this is wrong.';

/** The shortest time a person can take to read this task and answer it (contract.ts TOO_FAST). */
export const minAnswerMs = (t: { question: string; context: string | null }): number =>
  TOO_FAST.baseMs + TOO_FAST.perCharMs * ([...t.question].length + [...(t.context ?? '')].length);

// The rule is off under the unit tests, where answers are given the instant a task is opened; the tests of the
// rule itself switch it on. BLITZ_TOO_FAST=off switches it off for a run of the real engine (scripted checks).
let tooFastOn = process.env.BLITZ_TOO_FAST !== 'off' && !process.env.VITEST;
export const setTooFastForTests = (on: boolean): void => { tooFastOn = on; };

/** Answers that take a place on a task: handed in, and not thrown out for being too fast. */
// A rejected piece of written work frees its seat for someone else, and stays freed if our team later pays the
// dispute (that pay is held on its own). A rewrite the AI asked for keeps its seat while the person writes it. A
// shift ended before any check-in frees its seat too (job-life.ts closeShift), unless money back was claimed on it:
// that claim is still paid from the job, so the seat stays taken and the job never pays more than it held.
const counts = (a = ''): string =>
  `(${a}check_state != 'started' OR ${a}check_reason = '${REDO_REASON}') AND COALESCE(${a}check_reason, '') NOT IN ('${TOO_FAST_REASON}', '${REJECTED_REASON}', 'redo_expired', '${DISPUTE_PAID_REASON}')
   AND NOT (COALESCE(${a}check_reason, '') = 'shift_ended'
     AND NOT EXISTS (SELECT 1 FROM job_claims c WHERE c.task_id = ${a || 'answers.'}task_id AND c.worker_id = ${a || 'answers.'}worker_id))`;

/** Places on a task held right now: answers that count, plus people inside their held time (the count startTask
 *  checks), plus a shift whose time ran out with check-ins that the job ticker has not closed yet: it becomes a
 *  report waiting for review, so its place is not free. */
export function placesHeld(task: TaskRow, at: number): number {
  const c = getDb()
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM answers WHERE task_id = @t AND ${counts()}) AS submitted,
         (SELECT COUNT(*) FROM answers WHERE task_id = @t AND check_state = 'started' AND started_at > @cutoff
            AND COALESCE(check_reason, '') != '${REDO_REASON}') AS working,
         (SELECT COUNT(*) FROM answers a WHERE a.task_id = @t AND a.check_state = 'started' AND a.started_at <= @cutoff
            AND a.shift_ended_at IS NULL AND EXISTS (SELECT 1 FROM job_checkins ci WHERE ci.answer_id = a.id)) AS closing`,
    )
    .get({ t: task.id, cutoff: at - claimMs(task) }) as { submitted: number; working: number; closing: number };
  return c.submitted + c.working + c.closing;
}

/** May one more person take this task? A "buy until sure" question collects answers_wanted answers at a time. */
function slotFree(task: TaskRow, submitted: number, othersWorkingNow: number): boolean {
  // Written work: one place per seat; nobody agrees with anybody.
  // A panel vote: one place per person on the panel; every vote counts.
  if (task.answer_type === 'text' || task.panel === 1) return submitted + othersWorkingNow < task.workers_needed;
  if (task.need_confidence != null) return submitted + othersWorkingNow < (task.answers_wanted ?? 1);
  return hasFreeSlot(submitted, othersWorkingNow, task.workers_needed);
}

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
  // A closing or closed pay line does not stop work: a new one opens (flows/onboarding.ts) and the pay waits for it.
  if (isPaused()) fail(503, 'paused', 'We are taking a short break. Please come back soon.');
}

/**
 * An AI pays from its own wallet, through our server, straight into the worker's pay line, and only
 * while the worker's wallet is connected. So an AI's question goes only to someone it can pay right now.
 * Our own tasks are different: their pay waits in line until the pay line is ready.
 */
const canBePaidByAi = (w: WorkerRow) => w.channel_state === 'ready' && w.hub_connected === 1 && syncedRecently(w.id);

const FROM_DEMO_AI = 'ai_client_id IN (SELECT id FROM ai_clients WHERE is_demo = 1)';

/**
 * The tasks this worker may see and start, as SQL on `t`. Our demo worker (ops/demo-worker.mjs) is a program
 * that answers at random so the demo AI is never left waiting. It only ever gets questions from a demo AI
 * client: a paying AI must never be sold a random answer, and our own tasks need real people.
 */
function scopeFor(w: WorkerRow): string {
  // A program cannot take a photo or be near a place: those questions wait for a real person.
  if (w.is_demo === 1) return canBePaidByAi(w) ? `t.kind = 'ai' AND t.${FROM_DEMO_AI} AND t.photo = 0 AND t.near_lat IS NULL AND t.format IS NULL AND t.image IS NULL` : '0';
  return canBePaidByAi(w) ? "t.kind IN ('platform', 'ai')" : "t.kind = 'platform'";
}

/**
 * A task for one language goes only to people who said they speak it (@langs: their list as JSON).
 * Our demo worker answers demo questions in any language: it is labelled as a demo and never paid by a real AI.
 */
function speaks(w: WorkerRow): string {
  return w.is_demo === 1 ? '1' : '(t.language IS NULL OR t.language IN (SELECT value FROM json_each(@langs)))';
}

const levelName = (level: number) => TRUST_LEVELS.find((l) => l.level === level)?.name ?? String(level);

/** A question for chosen people (AskReq.only) is shown to them alone. SQL on `t`, with @w the worker. */
// A written task that takes applications stays listed for everyone (to apply); starting it needs an invite.
// A "mine_then_crowd" question (crowd_at) is the asker's own people's first, then anyone's.
// A group question is shown to whoever is in the group NOW, so taking a person out takes the question away too.
const INVITED = `(CASE WHEN t.pool IS NOT NULL
  THEN ((t.crowd_at IS NOT NULL AND t.crowd_at <= @now) OR EXISTS (SELECT 1 FROM ai_members gm WHERE gm.ai_client_id = t.ai_client_id AND gm.worker_id = @w))
  ELSE (t.apply_first = 1 OR NOT EXISTS (SELECT 1 FROM task_invites i WHERE i.task_id = t.id) OR EXISTS (SELECT 1 FROM task_invites i WHERE i.task_id = t.id AND i.worker_id = @w)) END)`;
// Nobody sees an asker's task they reported, or one hidden after reports (flows/reports.ts). Our own tasks and hidden
// checks stay whatever is reported: otherwise reporting everything would shed the checks.
const NOT_REPORTED = `((COALESCE(t.hidden, 0) = 0 OR EXISTS (SELECT 1 FROM answers ha WHERE ha.task_id = t.id AND ha.worker_id = @w))
  AND NOT EXISTS (SELECT 1 FROM task_reports tr WHERE tr.task_id = t.id AND tr.worker_id = @w AND t.kind = 'ai'))`;
// ...and never to a person the asking AI blocked (accounts/people.ts markPerson).
const NOT_BLOCKED = "NOT EXISTS (SELECT 1 FROM ai_marks m WHERE m.ai_client_id = t.ai_client_id AND m.worker_id = @w AND m.mark = 'blocked')";
export const isInvitedOrOpen = (taskId: string, workerId: string) =>
  getDb().prepare(`SELECT 1 FROM tasks t WHERE t.id = @t AND ${INVITED} AND ${NOT_BLOCKED} AND ${NOT_REPORTED}`).get({ t: taskId, w: workerId, now: now() }) !== undefined;

const isFromDemoAi = (taskId: string) =>
  getDb().prepare(`SELECT 1 FROM tasks WHERE id = ? AND kind = 'ai' AND ${FROM_DEMO_AI}`).get(taskId) !== undefined;

// ---- list ----

interface ListedTask extends TaskRow {
  submitted: number;
  others_working: number;
  mine_working: number;
  mine_redo: number;
  mine_applied: number;
  mine_picked: number;
}

export function listTasks(w: WorkerRow): TasksRes {
  requireCanWork(w);
  const db = getDb();
  const at = now();
  const mine = { w: w.id, now: at, startMs: START_CLAIM_MS, photoMs: PHOTO_CLAIM_MS, coin: PAY.id, langs: JSON.stringify(workerLanguages(w)), text: textTasksOn() && w.is_demo !== 1 ? 1 : 0 };

  // Normal tasks: open, not expired, not answered by me. Test questions are never listed.
  const real = (
    db
      .prepare(
        `SELECT t.*,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND ${counts('a.')}) AS submitted,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.worker_id != @w AND a.check_state = 'started' AND a.started_at > ${CUTOFF}
              AND COALESCE(a.check_reason, '') != '${REDO_REASON}') AS others_working,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state = 'started' AND a.started_at > ${CUTOFF}) AS mine_working,
           (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state IN ('pending', 'started') AND a.check_reason = '${REDO_REASON}') AS mine_redo,
           (SELECT COUNT(*) FROM work_applications ap WHERE ap.task_id = t.id AND ap.worker_id = @w) AS mine_applied,
           (SELECT COUNT(*) FROM work_applications ap WHERE ap.task_id = t.id AND ap.worker_id = @w AND ap.state = 'accepted') AS mine_picked
         FROM tasks t
         WHERE t.coin = @coin AND (${scopeFor(w)})
           AND ((t.state = 'open' AND (t.expires_at IS NULL OR t.expires_at > @now))
             -- a job I am working on stays listed for me until my time on it ends, even once it closed to others
             OR (t.job IS NOT NULL AND t.state IN ('open', 'answered') AND EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w
                   AND a.check_state = 'started' AND a.shift_ended_at IS NULL AND a.started_at > ${CUTOFF}))
             -- a rewrite the AI asked of me stays mine to send after the task's deadline (it ends once that is decided)
             OR (t.state IN ('open', 'answered') AND EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w
                   AND a.check_state IN ('pending', 'started') AND a.check_reason = '${REDO_REASON}')))
           AND ${speaks(w)}
           AND ${INVITED}
           AND ${NOT_REPORTED}
           AND (t.country IS NULL OR t.country = (SELECT cw.country FROM workers cw WHERE cw.id = @w))
           AND (${NOT_BLOCKED} OR EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state = 'started'))
           AND (t.answer_type != 'text' OR @text = 1)
           -- a paused job takes nobody new; whoever is on it (or rewriting) still sees it
           AND (COALESCE(t.paused, 0) = 0 OR EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w))
           -- the AI declined my application: the task is not for me
           AND NOT EXISTS (SELECT 1 FROM work_applications ap WHERE ap.task_id = t.id AND ap.worker_id = @w AND ap.state IN ('declined', 'removed'))
           AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state != 'started'
                             AND NOT (a.check_state = 'pending' AND COALESCE(a.check_reason, '') = '${REDO_REASON}'))`,
      )
      .all(mine) as ListedTask[]
  ).filter((t) => t.standing === 1 || t.mine_working > 0 || t.mine_redo > 0 || slotFree(t, t.submitted, t.others_working));

  // Hidden checks I have not answered yet. Every worker gets each one once, so no place rule applies.
  // Our demo worker answers at random by design: checking it would only block it.
  const hidden = w.is_demo === 1 ? [] : db
    .prepare(
      `SELECT t.* FROM tasks t JOIN known_answers k ON k.task_id = t.id AND k.use = 'hidden'
       WHERE t.kind = 'golden' AND t.state = 'open' AND t.coin = @coin AND ${speaks(w)}
         AND NOT EXISTS (SELECT 1 FROM task_reports tr WHERE tr.task_id = t.id AND tr.worker_id = @w AND t.kind = 'ai')
         AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = @w AND a.check_state != 'started')`,
    )
    .all({ w: w.id, coin: PAY.id, langs: mine.langs }) as TaskRow[];

  // Only work we can still pay for over this pay line (flows/payline-room.ts).
  const spare = w.channel_state === 'ready' ? spareRoom(w.id, at) : null;
  // A shift is paid a stretch at a time: what must fit is one stretch, not the hourly rate.
  const payable = <T extends { price: number; job?: string | null }>(t: T) => spare === null || largestPayment(t) <= spare;

  // Better-paid and photo tasks need a track record; near-a-place tasks need a recent position inside the radius.
  const level = levelOfWorker(w.id);
  const photoOk = mayTakePhotoTasks(w, level);
  let levelHidden = 0;
  const pos = positionOf(w.id, at);
  const distance = new Map<string, number>();
  let nearHidden = 0;
  let photoHidden = 0;
  const reachable = real.filter((t) => {
    if (t.min_level > level) {
      levelHidden += 1;
      return false;
    }
    // An asker's own people need no track record with us to send that asker a photo.
    if (t.photo === 1 && !photoOk && !isMember(t.ai_client_id, w.id)) {
      photoHidden += 1;
      return false;
    }
    const place = placeOf(t);
    if (!place) return true;
    if (!pos) {
      nearHidden += 1;
      return false;
    }
    if (!isInside(pos, place)) return false;
    distance.set(t.id, roundDistance(distanceM(pos, place)));
    return true;
  });
  return {
    tasks: mixTaskList(mixSeed(w.id), reachable.filter(payable), hidden.filter(payable), normalAnswersSinceLastHiddenCheck(w.id)).map((t) => ({
      ...taskView(t, distance.get(t.id) ?? null),
      applied: ((t as Partial<ListedTask>).mine_applied ?? 0) > 0,
      picked: ((t as Partial<ListedTask>).mine_picked ?? 0) > 0,
    })),
    nearHidden,
    photoHidden,
    levelHidden,
    minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
  };
}

/** The secret behind every mix seed, kept in our database so it survives restarts. Read once per database. */
let mixSalt: { db: ReturnType<typeof getDb>; salt: string } | null = null;

/** The worker id mixed with that secret, so a worker cannot work out the list order (checks/mix.ts). */
function mixSeed(workerId: string): string {
  const db = getDb();
  if (mixSalt?.db !== db) {
    db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('mix_salt', ?)").run(newToken());
    mixSalt = { db, salt: (db.prepare("SELECT value FROM settings WHERE key = 'mix_salt'").get() as { value: string }).value };
  }
  return sha256Hex(`${mixSalt.salt}:${workerId}`);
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

/** The biggest single payment a task makes to one person (a shift pays a stretch at a time). */
function largestPayment(t: { price: number; job?: string | null }): number {
  const pay = jobOf(t)?.pay;
  return pay?.type === 'hourly' ? sliceOf(t.price, pay) : t.price;
}

/** A job's private text, for the person who has just started it (and only them). */
const privateOf = (task: TaskRow): { privateContext?: string } => {
  const p = jobOf(task)?.privateContext;
  return p ? { privateContext: p } : {};
};

const myAnswer = (taskId: string, workerId: string) =>
  getDb().prepare('SELECT * FROM answers WHERE task_id = ? AND worker_id = ?').get(taskId, workerId) as AnswerRow | undefined;

export function startTask(w: WorkerRow, taskId: string): StartRes {
  requireCanWork(w);
  const db = getDb();
  // The AI asked for a rewrite: the place is still this person's (even after the deadline), and their clock starts again now.
  // Opened again during the rewrite (a reload): same place, and the clock keeps running from the first opening.
  const redo = db.prepare("SELECT a.id, a.check_state, a.started_at, a.reviewed_at, a.review_note, a.value FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.task_id = ? AND a.worker_id = ? AND t.answer_type = 'text' AND t.state IN ('open', 'answered') AND a.check_state IN ('pending', 'started') AND a.check_reason = ?").get(taskId, w.id, REDO_REASON) as { id: string; check_state: string; started_at: number; reviewed_at: number | null; review_note: string | null; value: string | null } | undefined;
  if (redo) {
    requireTextTasks();
    // Opened for the first time, or opened again after its held time ran out (the place is theirs either way; the
    // rewrite's real limit is its day, flows/work.ts workStep): the clock starts now, so it can still be sent.
    const restart = redo.check_state === 'pending' || now() - redo.started_at >= PHOTO_CLAIM_MS;
    // ...but only within its day: past it, opening must not start a new held time (that would let it be sent
    // in the minute before workStep closes it). Being written already, it keeps its own clock (rewriteStillOpen).
    if (restart && redo.reviewed_at !== null && now() - redo.reviewed_at >= WORK_RULES.autoApproveMs) {
      return fail(409, 'redo_closed', 'No new version came within a day of the request, so this rewrite is closed.');
    }
    if (restart) startRedo(redo.id);
    // What the AI asked for, and what they sent, so they change it instead of starting again from memory.
    return { startedAt: restart ? now() : redo.started_at, redo: { note: redo.review_note ?? '', text: parseJson<string>(redo.value) ?? '' } };
  }
  // A job someone is already working on (a shift, or a piece within its send-within time) stays theirs to reopen
  // after a reload, even once it closed to new people (deadline passed, paused or cancelled): they keep what they
  // can still earn.
  const running = db
    .prepare(
      `SELECT a.started_at FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE a.task_id = ? AND a.worker_id = ? AND t.job IS NOT NULL AND t.state IN ('open', 'answered') AND a.check_state = 'started'
         AND a.shift_ended_at IS NULL AND a.started_at > ? - COALESCE(t.claim_ms, ${PHOTO_CLAIM_MS})`,
    )
    .get(taskId, w.id, now()) as { started_at: number } | undefined;
  if (running) {
    requireTextTasks();
    const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow;
    return { startedAt: running.started_at, ...privateOf(t) };
  }
  const task = loadOpenTask(taskId);
  // Priced in a coin we no longer pay in: it could not be paid, so it cannot be started.
  if (task.coin !== PAY.id) return fail(409, 'task_closed', 'This task has closed.');
  if (w.is_demo === 1 && !isFromDemoAi(task.id)) return fail(409, 'not_for_demo', 'Our demo worker only answers questions from our demo AI.');
  // Someone already on it (reopening after a reload) keeps their place, even if the AI blocked them since.
  const onIt = myAnswer(task.id, w.id)?.check_state === 'started';
  if (!onIt && !isInvitedOrOpen(task.id, w.id)) return fail(409, 'not_for_you', 'This question was sent to other people.');
  if (task.paused === 1 && !myAnswer(task.id, w.id)) return fail(409, 'job_paused', 'This job is paused and takes nobody new right now.');
  if (task.answer_type === 'text') {
    requireTextTasks();
    if (w.is_demo === 1) return fail(409, 'not_for_demo', 'Written work is for people.');
    if (task.apply_first === 1 && !getDb().prepare('SELECT 1 FROM task_invites WHERE task_id = ? AND worker_id = ?').get(task.id, w.id)) {
      return fail(409, 'apply_first', 'Apply first: the AI picks who writes this one.');
    }
  }
  // The list hides it already; this stops a direct call from answering a language the worker did not claim.
  if (w.is_demo !== 1 && task.language !== null && !workerLanguages(w).includes(task.language as never)) {
    return fail(409, 'not_your_language', 'This task is for speakers of another language. Add the language on your tasks page if you speak it.');
  }
  if (w.is_demo !== 1 && task.country && !db.prepare('SELECT 1 FROM workers WHERE id = ? AND country = ?').get(w.id, task.country)) {
    return fail(409, 'not_for_you', 'This task is for people in another country.');
  }
  const level = levelOfWorker(w.id);
  if (task.min_level > level) {
    return fail(409, 'level_locked', `This better-paid task opens at the "${levelName(task.min_level)}" trust level. More good answers get you there.`);
  }
  if (task.photo === 1 && !mayTakePhotoTasks(w, level) && !isMember(task.ai_client_id, w.id)) {
    return fail(409, 'photo_locked', `Photo tasks open at the "${levelName(PHOTO_RULES.minLevel)}" trust level.`);
  }
  const place = placeOf(task);
  if (place) requireNear(w.id, place);
  if (task.kind === 'ai' && !canBePaidByAi(w)) {
    return fail(409, 'cannot_pay_you_yet', 'This task is paid straight to your wallet, so it needs your pay line ready and this page open. Please pick another one.');
  }
  const at = now();
  const spare = w.channel_state === 'ready' ? spareRoom(w.id, at) : null;
  if (spare !== null && largestPayment(task) > spare) {
    return fail(409, 'pay_line_full', 'Your pay line has too little left to pay for this task. Cash out on your earnings page; a fresh pay line opens by itself a couple of minutes later.');
  }
  return db.transaction((): StartRes => {
    const mine = myAnswer(task.id, w.id);
    if (mine && mine.check_state !== 'started') return fail(409, 'already_answered', 'You already answered this task.');
    // Same edge as the SQL below (started_at > cutoff), so at any moment exactly one worker can hold a single-worker task.
    const stillMine = mine != null && mine.started_at > at - claimMs(task);
    // Starting again while my place is still held changes nothing: the clock keeps running from the first start.
    if (stillMine) return { startedAt: mine.started_at, ...privateOf(task) };

    // Hidden checks and standing questions are for everyone: nobody holds a place on them.
    if (task.kind !== 'golden' && task.standing !== 1) {
      const c = db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM answers WHERE task_id = @t AND ${counts()}) AS submitted,
             (SELECT COUNT(*) FROM answers WHERE task_id = @t AND worker_id != @w AND check_state = 'started' AND started_at > @cutoff
                AND COALESCE(check_reason, '') != '${REDO_REASON}') AS others_working`,
        )
        .get({ t: task.id, w: w.id, cutoff: at - claimMs(task) }) as { submitted: number; others_working: number };
      if (!slotFree(task, c.submitted, c.others_working)) return fail(409, 'task_taken', 'Someone else is on this task. Please pick another one.');
    }
    if (mine) {
      // I opened it long ago and came back: the time spent is counted from now, not from the old visit.
      db.prepare('UPDATE answers SET started_at = ? WHERE id = ?').run(at, mine.id);
    } else {
      db.prepare("INSERT INTO answers (id, task_id, worker_id, check_state, started_at) VALUES (?, ?, ?, 'started', ?)").run(newId('a'), task.id, w.id, at);
    }
    return { startedAt: at, ...privateOf(task) };
  })();
}

// ---- answer ----

export function submitAnswer(w: WorkerRow, taskId: string, body: Record<string, unknown>): AnswerRes {
  requireCanWork(w);
  const db = getDb();
  const late = answerAfterClose(w, taskId, body);
  if (late) return late;
  const task = loadOpenTask(taskId);
  const mine = myAnswer(task.id, w.id);
  if (!mine) return fail(409, 'not_started', 'Please open the task first.');
  if (mine.check_state !== 'started') return fail(409, 'already_answered', 'You already answered this task.');

  // Written work: its own path, reviewed by the AI before it is paid (flows/work.ts).
  if (task.answer_type === 'text') return submitWork(w, task, mine.id, mine.started_at, body);

  let value: AnswerValue;
  if (task.format) {
    const why = formatProblem(task.format as AnswerFormat, body.value, parseJson<string[]>(task.options)?.length ?? 0);
    if (why) return fail(400, 'bad_answer', why);
    value = body.value as number;
  } else {
    const v = validateAnswer(task.answer_type, body.value, parseJson<string[]>(task.options));
    if (!v.ok) return fail(400, 'bad_answer', v.reason);
    value = v.value;
  }
  // A photo task needs this worker's own photo for it; any other task takes none.
  if (task.photo !== 1 && body.photoId !== undefined) return fail(400, 'no_photo_needed', 'This task does not take a photo.');
  const photo = task.photo === 1 ? photoForAnswer(body.photoId, w.id, task.id) : null;
  // A panel vote that asks why: an optional short reason, kept with the answer and shown to the AI only once paid.
  if (task.ask_reason !== 1 && body.reason !== undefined) return fail(400, 'no_reason_asked', 'This task does not ask for a reason.');
  const reason = task.ask_reason === 1 ? (shortText(body.reason, PANEL_RULES.reasonMaxChars, 'Your reason', 'bad_reason', true) ?? null) : null;
  // Near a place: still there when answering, not only when opening it.
  const place = placeOf(task);
  const distance = place ? requireNear(w.id, place) : null;

  db.transaction(() => {
    const at = now();
    if (photo) {
      const used = db.prepare('UPDATE photos SET answer_id = ? WHERE id = ? AND answer_id IS NULL AND data IS NOT NULL').run(mine.id, photo.id);
      if (used.changes !== 1) fail(409, 'photo_used', 'That photo was already used for an answer.');
    }
    const store = (state: 'passed' | 'failed' | 'pending', checkReason: string | null) =>
      db
        .prepare('UPDATE answers SET value = ?, check_state = ?, check_reason = ?, submitted_at = ?, duration_ms = ?, photo_id = ?, distance_m = ?, reason = ? WHERE id = ?')
        .run(JSON.stringify(value), state, checkReason, at, Math.max(0, at - mine.started_at), photo?.id ?? null, distance, reason, mine.id);

    const tookMs = Math.max(0, at - mine.started_at);
    if (tooFastOn && w.is_demo !== 1 && task.photo !== 1 && tookMs < minAnswerMs(task)) {
      // Not read, so not an answer: it takes no place on the task, is not paid, and counts against the person.
      store('failed', TOO_FAST_REASON);
      logEvent('answer.failed', { workerId: w.id, taskId: task.id }, { reason: TOO_FAST_REASON, tookMs, floorMs: minAnswerMs(task) });
      blockIfOftenTooFast(w);
    } else if (task.kind === 'golden') checkHidden(w, task, mine.id, value, store);
    else if (task.need_confidence != null) {
      store('pending', null);
      logEvent('answer.pending', { workerId: w.id, taskId: task.id });
      settleConfidence(task, false);
    } else if (task.panel === 1) {
      // A panel vote: no right answer, so every honest vote is passed and paid at once.
      store('passed', null);
      pass(task, mine.id, w.id);
      const votes = (db.prepare("SELECT value FROM answers WHERE task_id = ? AND check_state = 'passed'").all(task.id) as { value: string }[]).map(
        (a) => JSON.parse(a.value) as number,
      );
      const winner = panelDone(votes, task.workers_needed, task.stop_when_clear === 1);
      if (winner !== null) closeTask(task.id, 'answered', winner);
    } else if (task.workers_needed <= 1) {
      // One worker, no known answer: a valid answer is a passed answer.
      store('passed', null);
      pass(task, mine.id, w.id);
      // A standing question stays open for the next person; the unique answer per person stops repeats.
      if (task.standing !== 1) closeTask(task.id, 'answered', value);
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

/**
 * Pay if screened out (PRD feature 14): the task ran out of time while the worker was on it, inside their claim.
 * Their answer is kept but not used, and our server pays a small fee for the time, as Prolific does for people
 * screened out after they start. null when this is not that case (the normal path then decides).
 */
function answerAfterClose(w: WorkerRow, taskId: string, body: Record<string, unknown>): AnswerRes | null {
  const db = getDb();
  const at = now();
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task || task.kind === 'test') return null;
  if (task.state === 'open' && (task.expires_at == null || task.expires_at > at)) return null;
  const mine = myAnswer(task.id, w.id);
  // A rewrite the AI asked for keeps its place past the deadline and past its held time (counts() holds it; its
  // real limit is its day, flows/work.ts workStep), so a long rewrite sent after both is still taken.
  const rewrite = task.answer_type === 'text' && mine?.check_state === 'started' && mine.check_reason === REDO_REASON;
  if (!mine || mine.check_state !== 'started' || (!rewrite && at - mine.started_at >= claimMs(task))) return null; // same edge as the claim in startTask
  // Written work: the time ran out while they wrote, inside their held time. It is still read and paid if approved.
  if (task.answer_type === 'text') return task.state === 'open' || task.state === 'answered' ? submitWork(w, task, mine.id, mine.started_at, body) : null;
  const v = validateAnswer(task.answer_type, body.value, parseJson<string[]>(task.options));
  if (!v.ok) return fail(400, 'bad_answer', v.reason);
  const today = db
    .prepare("SELECT COUNT(*) AS n FROM answers WHERE worker_id = ? AND check_reason = ? AND submitted_at > ?")
    .get(w.id, SCREENED_OUT, at - 24 * 60 * 60_000) as { n: number };
  if (today.n >= SCREEN_OUT_MAX_PER_DAY) return null;

  const paymentId = db.transaction(() => {
    db.prepare("UPDATE answers SET value = ?, check_state = 'failed', check_reason = ?, submitted_at = ?, duration_ms = ? WHERE id = ? AND check_state = 'started'")
      .run(JSON.stringify(v.value), SCREENED_OUT, at, Math.max(0, at - mine.started_at), mine.id);
    logEvent('answer.screened_out', { workerId: w.id, taskId: task.id }, { taskState: task.state });
    return createPayment({ answerId: mine.id, workerId: w.id, taskId: task.id, taskKind: task.kind, price: COINS[task.coin as CoinId].screenOutFee, payer: 'server' }).paymentId;
  })();
  const payment = db.prepare('SELECT state FROM payments WHERE id = ?').get(paymentId) as { state: string };
  return {
    answerId: mine.id,
    check: 'screened_out',
    reason: REASON_TEXT[SCREENED_OUT],
    invoiceRequest: invoiceRequestFor(paymentId),
    queued: payment.state === 'awaiting_channel',
  };
}

/**
 * A several-person question ran out of time before enough people agreed (common with a short sign-off). The
 * answers that were waiting were honest work that can no longer be used, so they are treated like a screen-out:
 * not passed, not used, and our server pays the small screen-out fee (same daily cap). Answers over the cap just
 * fail with the plain reason. Called by the ask part when it marks the question expired.
 */
export function screenOutWaitingAnswers(taskId: string): void {
  const db = getDb();
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task) return;
  const waiting = db
    .prepare("SELECT id, worker_id FROM answers WHERE task_id = ? AND check_state = 'pending'")
    .all(taskId) as { id: string; worker_id: string }[];
  const at = now();
  const usedToday = db.prepare("SELECT COUNT(*) AS n FROM answers WHERE worker_id = ? AND check_reason = ? AND submitted_at > ?");
  const mark = db.prepare("UPDATE answers SET check_state = 'failed', check_reason = ? WHERE id = ? AND check_state = 'pending'");
  db.transaction(() => {
    for (const a of waiting) {
      const n = (usedToday.get(a.worker_id, SCREENED_OUT, at - 24 * 60 * 60_000) as { n: number }).n;
      if (n >= SCREEN_OUT_MAX_PER_DAY) {
        if (mark.run('no_agreement', a.id).changes === 1) logEvent('answer.failed', { workerId: a.worker_id, taskId }, { reason: 'no_agreement' });
        continue;
      }
      if (mark.run(SCREENED_OUT, a.id).changes !== 1) continue;
      logEvent('answer.screened_out', { workerId: a.worker_id, taskId }, { taskState: 'expired', waiting: true });
      createPayment({ answerId: a.id, workerId: a.worker_id, taskId, taskKind: task.kind, price: COINS[task.coin as CoinId].screenOutFee, payer: 'server' });
    }
  })();
}

function pass(task: TaskRow, answerId: string, workerId: string): void {
  logEvent('answer.passed', { workerId, taskId: task.id });
  createPayment({ answerId, workerId, taskId: task.id, taskKind: task.kind, price: task.price });
}

function closeTask(taskId: string, state: 'answered' | 'no_agreement', result: AnswerValue | null): void {
  getDb().prepare('UPDATE tasks SET state = ?, result = ? WHERE id = ?').run(state, result == null ? null : JSON.stringify(result), taskId);
  logEvent(state === 'answered' ? 'task.answered' : 'task.no_agreement', { taskId });
}

/** Too fast, again and again: the same end as failing the hidden checks. */
function blockIfOftenTooFast(w: WorkerRow): void {
  const db = getDb();
  const last = db
    // A tip is not an answer: an AI tipping someone many times must not push their too-fast answers out of view.
    .prepare(
      `SELECT a.check_reason FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE a.worker_id = ? AND t.kind != 'tip' AND a.check_state IN ('passed', 'failed', 'pending')
       ORDER BY a.submitted_at DESC, a.rowid DESC LIMIT ?`,
    )
    .all(w.id, TOO_FAST.window) as { check_reason: string | null }[];
  const fast = last.filter((a) => a.check_reason === TOO_FAST_REASON).length;
  if (fast < TOO_FAST.blockAfter) return;
  const done = db.prepare('UPDATE workers SET blocked = 1, blocked_reason = ? WHERE id = ? AND blocked != 1').run(TOO_FAST_BLOCK_MESSAGE, w.id);
  if (done.changes === 1) logEvent('worker.blocked', { workerId: w.id }, { reason: TOO_FAST_REASON, tooFast: fast, outOf: last.length });
}

/**
 * "Buy until sure": work out how sure the answers so far are (each person's vote weighs their skill for this
 * kind of task) and either stop, or open the task to the fewest more people that could make it sure enough.
 * `timeUp`: no more people can be asked; the best answer so far is the answer. Returns true when the task closed.
 */
function settleConfidence(task: TaskRow, timeUp: boolean): boolean {
  const db = getDb();
  const waiting = db
    .prepare("SELECT id, worker_id, value FROM answers WHERE task_id = ? AND check_state = 'pending' ORDER BY submitted_at, rowid")
    .all(task.id) as { id: string; worker_id: string; value: string }[];
  if (waiting.length === 0) return false;
  const kind = kindOfTask(task);
  const skills = skillsFor(waiting.map((a) => a.worker_id), kind);
  const votes = waiting.map((a) => ({ value: JSON.parse(a.value) as AnswerValue, skill: skills.get(a.worker_id)! }));
  const rule = {
    classes: classCount(task.answer_type as never, parseJson<string[]>(task.options)?.length ?? 0),
    need: task.need_confidence!,
    maxWorkers: task.max_workers ?? 1,
    usualSkill: usualSkill(kind),
  };
  const decision: ConfidenceDecision = timeUp ? decideConfidenceAtDeadline(votes, rule) : decideConfidence(votes, rule);
  if (decision.status === 'wait') return false;
  addConfidenceStep(task.id, waiting.length, decision.confidence);
  if (decision.status === 'ask_more') {
    db.prepare('UPDATE tasks SET answers_wanted = ?, confidence = ? WHERE id = ?').run(waiting.length + decision.more, decision.confidence, task.id);
    logEvent('task.ask_more', { taskId: task.id }, { answers: waiting.length, confidence: decision.confidence, need: rule.need, more: decision.more });
    return false;
  }

  const setCheck = db.prepare('UPDATE answers SET check_state = ?, check_reason = ? WHERE id = ?');
  const record = db.prepare('UPDATE tasks SET confidence = ?, confidence_reached = ?, asked = ? WHERE id = ?');
  const weighed = db.prepare('UPDATE answers SET skill_used = ? WHERE id = ?');
  waiting.forEach((a, i) => weighed.run(votes[i]!.skill, a.id));
  if (decision.status === 'no_agreement') {
    for (const a of waiting) {
      setCheck.run('failed', 'no_agreement', a.id);
      logEvent('answer.failed', { workerId: a.worker_id, taskId: task.id }, { reason: 'no_agreement' });
    }
    record.run(decision.confidence, 0, waiting.length, task.id);
    closeTask(task.id, 'no_agreement', null);
    return true;
  }
  waiting.forEach((a, i) => {
    if (sameAnswer(votes[i]!.value, decision.winner)) {
      setCheck.run('passed', null, a.id);
      pass(task, a.id, a.worker_id);
    } else {
      setCheck.run('failed', 'disagreed', a.id);
      logEvent('answer.failed', { workerId: a.worker_id, taskId: task.id }, { reason: 'disagreed' });
    }
  });
  record.run(decision.confidence, decision.reached ? 1 : 0, waiting.length, task.id);
  logEvent('task.confidence', { taskId: task.id }, { confidence: decision.confidence, need: rule.need, reached: decision.reached, asked: waiting.length, timeUp });
  closeTask(task.id, 'answered', decision.winner);
  return true;
}

/** One point on the receipt's line: after this many answers, this sure. A repeat of the same count replaces it. */
function addConfidenceStep(taskId: string, answers: number, confidence: number): void {
  const db = getDb();
  const row = db.prepare('SELECT confidence_steps FROM tasks WHERE id = ?').get(taskId) as { confidence_steps: string | null };
  const steps = (parseJson<ConfidenceStep[]>(row.confidence_steps) ?? []).filter((s) => s.answers !== answers);
  steps.push({ answers, confidence: Math.round(confidence * 10_000) / 10_000 });
  db.prepare('UPDATE tasks SET confidence_steps = ? WHERE id = ?').run(JSON.stringify(steps.slice(-CONFIDENCE_RULES.maxWorkers)), taskId);
}

/**
 * A "buy until sure" question whose time ran out with answers waiting: those answers are the answer (the best
 * one, with its real confidence), instead of being thrown away. true when it closed the task that way.
 * Called by the ask part before it would mark the question expired.
 */
export function settleConfidenceAtDeadline(taskId: string): boolean {
  const db = getDb();
  return db.transaction((): boolean => {
    const task = db.prepare("SELECT * FROM tasks WHERE id = ? AND state = 'open' AND need_confidence IS NOT NULL").get(taskId) as TaskRow | undefined;
    return task ? settleConfidence(task, true) : false;
  })();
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
