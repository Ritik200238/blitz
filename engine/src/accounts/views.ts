// Turns database rows into the shapes the screens get (contract.ts).
// Every part of the engine that answers a worker's page uses these, so a worker, a task and a
// payment always look the same no matter which route sent them.
//
// Safety: a TaskView never carries `kind` (only whether an AI asked, which is false for hidden checks and our
// own tasks alike), the AI's guess or a known answer. That is why right
// answers live in their own table and why this file never reads it.
import type { AnswerFormat } from '../contract.ts';
import { checksBeforeCoins } from '../flows/onboarding.ts';
import { personPlace, servicesOf } from './profile.ts';
import { jobViewOf } from './job-spec.ts';
import {
  COINS,
  type CoinId,
  EST_SECONDS_BY_TYPE,
  LANGUAGES,
  type LanguageCode,
  TEST_MAX_ATTEMPTS,
  type AnswerType,
  type AnswerValue,
  type CoinsState,
  type InvoiceRequest,
  type LockedAnswerPayload,
  type PayLineState,
  type PaymentState,
  type PaymentView,
  type TaskView,
  type TestState,
  type TrustLevel,
  type WorkerView,
  type ConfidenceStep,
  type SureView,
} from '../contract.ts';
import { getDb, now } from '../db.ts';
import { spareRoom } from '../flows/payline-room.ts';
import { payLineAhead } from '../flows/onboarding.ts';
import type { WorkerRow } from '../session.ts';
import { parseJson } from '../util.ts';
import { MIN_WORK_MS_FOR_HOURLY, earningsFor, hourlyUsd } from './earnings.ts';
import { config } from '../config.ts';
import { placeOf } from './position.ts';

/** Dollars per whole coin: fixed for a dollar coin, the market figure in the settings for CKB, else null. */
const usdPerCoin = (coin: CoinId): number | null => COINS[coin]?.usdPerCoin ?? (coin === 'ckb' ? config.USD_PER_CKB : null);
import { trustOf } from '../checks/hidden.ts';
import { skillsView } from './skills.ts';
import { levelView, SCREENED_OUT } from './levels.ts';

export { SCREENED_OUT };

/** One row of the `tasks` table. */
export interface TaskRow {
  id: string;
  coin: string;
  kind: string; // platform | ai | golden | test (never sent to a worker)
  question: string;
  context: string | null;
  answer_type: string;
  options: string | null; // JSON string[]
  price: number;
  workers_needed: number;
  ai_client_id: string | null;
  ai_guess: string | null; // JSON AnswerValue (never sent to a worker)
  max_price: number | null;
  judge_code: string | null;
  state: string;
  result: string | null; // JSON AnswerValue
  created_at: number;
  expires_at: number | null;
  settled_at: number | null;
  language: string | null;
  purpose: string;
  photo: number;
  near_lat: number | null;
  near_lng: number | null;
  near_radius_m: number | null;
  /** 1: our own question, open for good; each person answers it once. */
  standing: number;
  min_level: number;
  apply_first?: number;
  prepaid?: number;
  fee?: number;
  /** "Buy until sure" (checks/confidence.ts); null on every other task. */
  need_confidence: number | null;
  max_workers: number | null;
  answers_wanted: number | null;
  confidence: number | null;
  confidence_reached: number | null;
  /** A job (accounts/job-spec.ts); null on everything else. */
  job?: string | null;
  /** A panel vote: JSON (string | null)[] of a link per option, and 1 when people add a reason. */
  option_links?: string | null;
  ask_reason?: number;
  panel?: number;
  stop_when_clear?: number;
  claim_ms?: number | null;
  hold_total?: number | null;
  paused?: number;
  parent_task_id?: string | null;
  item?: string | null;
  format?: string | null;
  image?: string | null;
  option_images?: string | null;
  glance?: number;
  country?: string | null;
}

/** A worker's languages as stored (JSON list); anything unknown is dropped. */
export function workerLanguages(w: { languages?: string | null }): LanguageCode[] {
  const list = parseJson<unknown>(w.languages ?? '[]');
  return Array.isArray(list) ? list.filter((x): x is LanguageCode => typeof x === 'string' && Object.hasOwn(LANGUAGES, x)) : [];
}

/** Stars AIs gave this person's paid answers (accounts/people.ts writes them). */
function ratingRow(workerId: string): { stars: number; count: number } | null {
  const r = getDb().prepare('SELECT AVG(stars) AS s, COUNT(*) AS n FROM ratings WHERE worker_id = ?').get(workerId) as { s: number | null; n: number };
  return r.n > 0 && r.s !== null ? { stars: Math.round(r.s * 10) / 10, count: r.n } : null;
}

export function workerView(w: WorkerRow): WorkerView {
  const queued = getDb()
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE worker_id = ? AND state = 'awaiting_channel'")
    .get(w.id) as { n: number; amount: number };
  const deniedReason = w.coins_denied_reason === 'device' || w.coins_denied_reason === 'daily_cap' ? w.coins_denied_reason : null;
  return {
    id: w.id,
    inviteCode: w.invite_code ?? '',
    pubkey: w.pubkey,
    address: w.address,
    isJudge: w.judge_code != null,
    listed: w.listed !== 0,
    place: personPlace(w.id),
    services: servicesOf(w.id),
    rating: ratingRow(w.id),
    isDemo: w.is_demo === 1,
    testState: w.test_state as TestState,
    testAttemptsLeft: Math.max(0, TEST_MAX_ATTEMPTS - w.test_attempts),
    coinsState: w.coins_state as CoinsState,
    coinsTx: w.coins_tx,
    coinsDeniedReason: deniedReason,
    checksBeforeCoins: w.coins_state === 'none' ? checksBeforeCoins(w) : 0,
    payLineState: w.channel_state as PayLineState,
    payLineError: w.channel_error,
    payLineAhead: payLineAhead(w),
    blocked: w.blocked === 1,
    blockedReason: w.blocked_reason,
    trust: trustOf(w.golden_seen, w.golden_correct),
    level: levelView(w.id),
    skills: skillsView(w.id),
    earnings: earningsFor(w.id),
    queuedPayments: queued.n,
    queuedAmount: queued.amount,
    payLineRoom: w.channel_state === 'ready' ? spareRoom(w.id, now()) : null,
    languages: workerLanguages(w),
  };
}

/** distanceM: from the worker's last shared position to the task's place, rounded; null when unknown. */
export function taskView(t: TaskRow, distanceM: number | null = null): TaskView {
  const answerType = t.answer_type as AnswerType;
  const place = placeOf(t);
  return {
    id: t.id,
    question: t.question,
    context: t.context,
    answerType,
    options: answerType === 'choice' || t.format === 'multi' || t.format === 'rank' ? parseJson<string[]>(t.options) : null,
    format: (t.format ?? null) as AnswerFormat | null,
    image: t.image ?? null,
    optionImages: parseJson<(string | null)[]>(t.option_images ?? null),
    glance: t.glance === 1,
    price: t.price,
    estSeconds: EST_SECONDS_BY_TYPE[answerType],
    hourlyUsd: t.photo === 1 ? null : hourlyUsd(t.price, EST_SECONDS_BY_TYPE[answerType] * 1000, COINS[t.coin as CoinId]?.asDollarsPerCoin ?? usdPerCoin(t.coin as CoinId)),
    workersNeeded: t.workers_needed,
    fromAi: t.kind === 'ai',
    language: t.language !== null && Object.hasOwn(LANGUAGES, t.language) ? (t.language as LanguageCode) : null,
    purpose: t.purpose === 'signoff' ? 'signoff' : 'question',
    // Only AI questions have a real deadline a person should see; our own tasks never end on their own.
    expiresAt: t.kind === 'ai' ? t.expires_at : null,
    photo: t.photo === 1,
    near: place ? { ...place, distanceM } : null,
    panel: answerType === 'choice' && t.panel === 1,
    optionLinks: answerType === 'choice' && t.option_links ? parseJson<(string | null)[]>(t.option_links) : null,
    askReason: (answerType === 'choice' || t.format != null) && t.ask_reason === 1,
    level: (t.min_level ?? 1) as TrustLevel,
    applyFirst: t.apply_first === 1,
    applied: false,
    picked: false,
    job: jobViewOf(t),
  };
}

interface PaymentJoinRow {
  format: AnswerFormat | null;
  id: string;
  task_context: string | null;
  coin: string;
  task_id: string;
  answer_id: string;
  amount: number;
  fee: number | null;
  payer: string;
  state: string;
  payment_hash: string | null;
  pay_ms: number | null;
  created_at: number;
  paid_at: number | null;
  question: string;
  answer_type: string;
  options: string | null;
  ai_guess: string | null;
  value: string | null;
  check_reason: string | null;
  duration_ms: number | null;
  task_prepaid: number;
  charged: number;
  task_kind: string;
  is_demo: number;
  need_confidence: number | null;
  max_workers: number | null;
  confidence: number | null;
  confidence_reached: number | null;
  confidence_steps: string | null;
  skill_used: number | null;
  /** An extra on a job: slice | bonus | expense (tasks.item), and the job's own question. */
  item: string | null;
  for_job: string | null;
}

const PAYMENT_JOIN = `
  SELECT t.format, p.id, p.coin, p.task_id, p.answer_id, p.amount,
         -- what the AI paid on top: on a prepaid question, what its balance was charged for THIS answer beyond the
         -- price (our fee; none when nothing was charged, e.g. a screen-out our server pays); else what the AI's own
         -- payment carried (the fee our hub took to forward it)
         CASE WHEN t.prepaid = 1 THEN (SELECT NULLIF(m.amount - p.amount, 0) FROM prepaid_moves m WHERE m.payment_id = p.id AND m.kind = 'spend')
              ELSE p.fee END AS fee,
         p.payer, p.state, p.payment_hash, p.pay_ms, p.created_at, p.paid_at,
         t.question, t.answer_type, t.options, t.ai_guess, t.context AS task_context,
         t.need_confidence, t.max_workers, t.confidence, t.confidence_reached, t.confidence_steps, a.skill_used,
         a.value, a.check_reason, a.duration_ms, t.kind AS task_kind, t.prepaid AS task_prepaid, t.item,
         (SELECT j.question FROM tasks j WHERE j.id = t.parent_task_id) AS for_job,
         EXISTS (SELECT 1 FROM prepaid_moves m WHERE m.payment_id = p.id AND m.kind = 'spend') AS charged,
         w.is_demo
  FROM payments p
  JOIN tasks t ON t.id = p.task_id
  JOIN answers a ON a.id = p.answer_id
  JOIN workers w ON w.id = p.worker_id
`;

/** The columns a "buy until sure" question keeps about itself. */
export interface SureColumns {
  need_confidence: number | null;
  max_workers: number | null;
  confidence: number | null;
  confidence_reached: number | null;
  confidence_steps: string | null;
}
/** How a "buy until sure" question went (null for any other question): from our own records only. */
export function sureView(t: SureColumns): SureView | null {
  if (t.need_confidence === null) return null;
  return {
    need: t.need_confidence,
    confidence: t.confidence === null ? null : Math.round(t.confidence * 10_000) / 10_000,
    reached: t.confidence_reached === null ? null : t.confidence_reached === 1,
    maxPeople: t.max_workers ?? 1,
    steps: parseJson<ConfidenceStep[]>(t.confidence_steps) ?? [],
  };
}

function toPaymentView(r: PaymentJoinRow): PaymentView | null {
  // A payment only exists for a submitted answer, so a missing value means broken data: show nothing rather than a made-up answer.
  const answer = parseJson<AnswerValue>(r.value);
  if (answer == null) return null;
  const answerType = r.answer_type as AnswerType;
  return {
    id: r.id,
    coin: r.coin as CoinId,
    taskId: r.task_id,
    question: r.question,
    amount: r.amount,
    fee: r.fee,
    payer: r.payer === 'ai' ? 'ai' : 'server',
    state: r.state as PaymentState,
    paymentHash: r.payment_hash,
    payMs: r.pay_ms,
    createdAt: r.created_at,
    paidAt: r.paid_at,
    aiGuess: parseJson<AnswerValue>(r.ai_guess),
    answer,
    answerType,
    options: answerType === 'choice' || r.format === 'multi' || r.format === 'rank' ? parseJson<string[]>(r.options) : null,
    ...(r.format ? { format: r.format } : {}),
    isDemoWorker: r.is_demo === 1,
    basis:
      r.task_kind === 'tip'
        ? r.item === 'slice' || r.item === 'bonus' || r.item === 'expense'
          ? r.item
          : 'tip'
        : r.check_reason === SCREENED_OUT
        ? 'screened_out'
        : r.payer !== 'ai' && r.task_kind === 'ai'
          ? r.task_prepaid === 1 && r.charged === 1
            ? 'prepaid'
            : 'ai_went_quiet'
          : 'answer',
    workMs: r.duration_ms,
    // Under a few seconds the per-hour figure is silly ($150 an hour for a 1 s tap), so the receipt shows only the time.
    hourlyUsd: r.duration_ms === null || r.duration_ms < MIN_WORK_MS_FOR_HOURLY ? null : hourlyUsd(r.amount, r.duration_ms, usdPerCoin(r.coin as CoinId)),
    minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
    sure: (() => {
      const sure = sureView(r);
      return sure && { ...sure, skill: r.skill_used };
    })(),
    ...(r.item !== null && r.for_job !== null ? { forJob: r.for_job } : {}),
    ...(r.task_kind === 'tip' && r.item === null && r.task_context ? { tipNote: r.task_context } : {}),
  };
}

export function paymentView(paymentId: string): PaymentView | null {
  const r = getDb().prepare(`${PAYMENT_JOIN} WHERE p.id = ?`).get(paymentId) as PaymentJoinRow | undefined;
  return r ? toPaymentView(r) : null;
}

/** SQL on `t`: the question is private, itself or through the job or question this payment is an extra on. */
// Hidden after reports counts too: its words leave the public pages (the asker and the person paid still see them).
const PRIVATE = '(COALESCE(t.private, 0) = 1 OR COALESCE(t.hidden, 0) = 1 OR EXISTS (SELECT 1 FROM tasks pt WHERE pt.id = t.parent_task_id AND pt.private = 1))';

/** Whose private receipt this is: the person paid, and the account that asked. Null when it is not private. */
export function privateOwners(paymentId: string): { workerId: string; aiClientId: string | null } | null {
  const r = getDb()
    .prepare(`SELECT p.worker_id, t.ai_client_id FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.id = ? AND ${PRIVATE}`)
    .get(paymentId) as { worker_id: string; ai_client_id: string | null } | undefined;
  return r ? { workerId: r.worker_id, aiClientId: r.ai_client_id } : null;
}

/** A private receipt as a stranger sees it: that a payment was made, when and how fast, and nothing about the question. */
export function masked(p: PaymentView): PaymentView {
  const { tipNote: _note, forJob: _job, ...rest } = p;
  return { ...rest, private: true, question: '', answer: '', options: null, aiGuess: null, sure: null };
}

/**
 * Every paid payment, newest paid first, for the public receipts list. The cursor is "<paidAt>.<id>" of the
 * last row shown. Only what each receipt page already shows publicly.
 */
export function paidPaymentViews(opts: { peopleOnly: boolean; after: { paidAt: number; id: string } | null; limit: number }): PaymentView[] {
  const where = [
    "p.state = 'paid'",
    opts.peopleOnly ? 'w.is_demo = 0' : '1',
    `NOT ${PRIVATE}`,
    opts.after ? '(p.paid_at < @at OR (p.paid_at = @at AND p.id < @id))' : '1',
  ].join(' AND ');
  const rows = getDb()
    .prepare(`${PAYMENT_JOIN} WHERE ${where} ORDER BY p.paid_at DESC, p.id DESC LIMIT @limit`)
    .all({ at: opts.after?.paidAt ?? 0, id: opts.after?.id ?? '', limit: opts.limit }) as PaymentJoinRow[];
  return rows.map(toPaymentView).filter((p): p is PaymentView => p !== null);
}

/** One worker's payments, newest first. */
export function paymentViewsForWorker(workerId: string, limit = 200): PaymentView[] {
  const rows = getDb()
    .prepare(`${PAYMENT_JOIN} WHERE p.worker_id = ? ORDER BY p.created_at DESC, p.rowid DESC LIMIT ?`)
    .all(workerId, limit) as PaymentJoinRow[];
  return rows.map(toPaymentView).filter((p): p is PaymentView => p !== null);
}

/**
 * What the worker's wallet needs to make the invoice for one passed answer.
 * Only while the payment is waiting for that invoice: in any other state asking again would
 * make a second invoice for an answer that is already being paid.
 */
export function invoiceRequestFor(paymentId: string): InvoiceRequest | null {
  const r = getDb()
    .prepare(
      `SELECT p.id, p.amount, p.coin, p.state, p.task_id, p.answer_id, t.answer_type, a.value,
              (SELECT ph.sha256 FROM photos ph WHERE ph.id = a.photo_id) AS photo
       FROM payments p JOIN tasks t ON t.id = p.task_id JOIN answers a ON a.id = p.answer_id
       WHERE p.id = ?`,
    )
    .get(paymentId) as
    | { id: string; amount: number; coin: string; state: string; task_id: string; answer_id: string; answer_type: string; value: string | null; photo: string | null }
    | undefined;
  if (!r || r.state !== 'awaiting_invoice') return null;
  const value = parseJson<AnswerValue>(r.value);
  if (value == null) return null;
  return {
    paymentId: r.id,
    amount: r.amount,
    coin: r.coin as CoinId,
    payload: lockedPayload(r.task_id, r.answer_id, r.answer_type as LockedAnswerPayload['type'], value, r.photo),
  };
}

/**
 * What the worker's wallet locks. The photo's SHA-256 is added only for an answer that has a photo, so every
 * other answer locks exactly the four fields it always did.
 */
export function lockedPayload(taskId: string, answerId: string, type: LockedAnswerPayload['type'], value: AnswerValue, photo: string | null): LockedAnswerPayload {
  return photo === null ? { taskId, answerId, type, value } : { taskId, answerId, type, value, photo };
}
