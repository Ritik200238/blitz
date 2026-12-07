// "Ask a human": everything the AI side does to the database.
// The HTTP routes (routes/ask.ts, routes/be-the-ai.ts) only parse requests and call into here.
//
// This part never calls another part of the engine. It writes `tasks` rows (kind 'ai') and reads the
// `answers` and `payments` rows the accounts and money parts write for them (docs/ARCHITECTURE.md,
// "The database is the meeting point"). The only payments it changes are payer = 'ai' rows, and only to
// record a proof the AI sent.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTPException } from 'hono/http-exception';
import {
  PRICE_BY_TYPE,
  type AnswerType,
  type AnswerValue,
  type AskRes,
  type AskStatusRes,
  type LastHop,
  type Offer,
} from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId, newToken, sha256Hex } from '../util.ts';

// ---------------------------------------------------------------------------------------------
// Limits (our choice). Small on purpose: a task is one short question a person answers in seconds.
// ---------------------------------------------------------------------------------------------
export const ASK_LIMITS = {
  questionMin: 3,
  questionMax: 500,
  contextMax: 2000,
  optionsMin: 2,
  optionsMax: 6,
  optionMaxChars: 80,
  /** How long a question waits for people before it is closed. */
  ttlMs: 30 * 60_000,
  /**
   * Once a person's answer has passed, the AI gets at least this long to pay, even if the 30 minutes
   * run out meanwhile. Otherwise an answer given in the last second would never be paid.
   */
  payWindowMs: 5 * 60_000,
  /** One AI cannot flood the task list. */
  maxOpenPerClient: 25,
  maxProofsPerCall: 10,
} as const;

const ANSWER_TYPES: readonly AnswerType[] = ['yes_no', 'choice', 'number'];
const ASK_FIELDS = new Set(['question', 'context', 'answerType', 'options', 'maxPrice', 'workers', 'guess']);

/** One row of `tasks`, as this part reads it. */
export interface AskTaskRow {
  id: string;
  kind: string;
  question: string;
  context: string | null;
  answer_type: string;
  options: string | null;
  price: number;
  workers_needed: number;
  ai_client_id: string | null;
  ai_guess: string | null;
  max_price: number | null;
  judge_code: string | null;
  state: string;
  result: string | null;
  created_at: number;
  expires_at: number | null;
  settled_at: number | null;
}

/** The columns of `payments` this part reads. */
interface AskPaymentRow {
  id: string;
  answer_id: string;
  worker_id: string;
  amount: number;
  state: string;
  invoice: string | null;
  payment_hash: string | null;
  ciphertext: string | null;
  iv: string | null;
  last_hop: string | null;
  preimage: string | null;
  pay_started_at: number | null;
  created_at: number;
  invoiced_at: number | null;
}

// ---------------------------------------------------------------------------------------------
// Checking what the AI sent
// ---------------------------------------------------------------------------------------------

/** The only values an answer (or a guess) can be. Rule 6: answers are data, never text. */
export function isValidAnswerValue(type: AnswerType, value: unknown, optionCount: number): value is AnswerValue {
  if (type === 'yes_no') return typeof value === 'boolean';
  if (type === 'choice') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < optionCount;
  return typeof value === 'number' && Number.isFinite(value);
}

// Control characters would break the task card; direction-override characters can make a question
// read differently from what was sent. Neither has a place in a short question.
const UNSAFE_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F‪-‮⁦-⁩]/;
const chars = (s: string) => [...s].length;

export interface AskInput {
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  maxPrice: number;
  workers: 1 | 3;
  guess: AnswerValue | null;
}

/** Strict check of an AskReq. Throws a 400 with a plain reason; returns the cleaned-up question. */
export function parseAskReq(body: unknown): AskInput {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) fail(400, 'bad_request', 'Send one JSON object.');
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!ASK_FIELDS.has(key)) fail(400, 'unknown_field', `Unknown field "${key.slice(0, 40)}".`);
  }

  if (typeof b.question !== 'string') fail(400, 'bad_question', 'question must be text.');
  const question = (b.question as string).trim();
  if (chars(question) < ASK_LIMITS.questionMin || chars(question) > ASK_LIMITS.questionMax) {
    fail(400, 'bad_question', `question must be ${ASK_LIMITS.questionMin} to ${ASK_LIMITS.questionMax} characters.`);
  }
  if (UNSAFE_CHARS.test(question)) fail(400, 'bad_question', 'question has characters that cannot be shown.');

  let context: string | null = null;
  if (b.context !== undefined) {
    if (typeof b.context !== 'string') fail(400, 'bad_context', 'context must be text.');
    const trimmed = (b.context as string).trim();
    if (chars(trimmed) > ASK_LIMITS.contextMax) fail(400, 'bad_context', `context can be at most ${ASK_LIMITS.contextMax} characters.`);
    if (UNSAFE_CHARS.test(trimmed)) fail(400, 'bad_context', 'context has characters that cannot be shown.');
    context = trimmed === '' ? null : trimmed;
  }

  if (typeof b.answerType !== 'string' || !ANSWER_TYPES.includes(b.answerType as AnswerType)) {
    fail(400, 'bad_answer_type', 'answerType must be yes_no, choice or number.');
  }
  const answerType = b.answerType as AnswerType;

  let options: string[] | null = null;
  if (answerType === 'choice') {
    if (!Array.isArray(b.options)) fail(400, 'bad_options', 'A choice question needs options.');
    const raw = b.options as unknown[];
    if (raw.length < ASK_LIMITS.optionsMin || raw.length > ASK_LIMITS.optionsMax) {
      fail(400, 'bad_options', `A choice question needs ${ASK_LIMITS.optionsMin} to ${ASK_LIMITS.optionsMax} options.`);
    }
    options = raw.map((o) => {
      if (typeof o !== 'string') fail(400, 'bad_options', 'Every option must be text.');
      const t = (o as string).trim();
      if (t === '' || chars(t) > ASK_LIMITS.optionMaxChars) fail(400, 'bad_options', `Every option must be 1 to ${ASK_LIMITS.optionMaxChars} characters.`);
      if (UNSAFE_CHARS.test(t) || /[\r\n\t]/.test(t)) fail(400, 'bad_options', 'An option has characters that cannot be shown.');
      return t;
    });
    // Two options that read the same would make the answer (an option number) meaningless.
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) fail(400, 'bad_options', 'Options must be different from each other.');
  } else if (b.options !== undefined) {
    fail(400, 'bad_options', 'Only a choice question can have options.');
  }

  if (typeof b.maxPrice !== 'number' || !Number.isSafeInteger(b.maxPrice) || b.maxPrice <= 0) {
    fail(400, 'bad_max_price', 'maxPrice must be a whole number of shannons above 0.');
  }
  const maxPrice = b.maxPrice as number;

  if (b.workers !== undefined && b.workers !== 1 && b.workers !== 3) fail(400, 'bad_workers', 'workers must be 1 or 3.');
  const workers: 1 | 3 = b.workers === 3 ? 3 : 1;

  let guess: AnswerValue | null = null;
  if (b.guess !== undefined) {
    if (!isValidAnswerValue(answerType, b.guess, options?.length ?? 0)) {
      fail(400, 'bad_guess', 'guess must be a possible answer: true/false, an option number, or a number.');
    }
    guess = b.guess as AnswerValue;
  }

  return { question, context, answerType, options, maxPrice, workers, guess };
}

/** Our price per person for this kind of answer. */
export const priceFor = (answerType: AnswerType) => PRICE_BY_TYPE[answerType];

/** 422 with the price we need, so the AI can decide again without guessing. */
export function refusePrice(input: AskInput): never {
  const price = priceFor(input.answerType);
  throw new HTTPException(422, {
    res: Response.json(
      {
        error: 'price_too_low',
        message: `This kind of question costs ${price} shannons per person. Your maxPrice is ${input.maxPrice}.`,
        price,
        workers: input.workers,
      },
      { status: 422 },
    ),
  });
}

// ---------------------------------------------------------------------------------------------
// Creating a question
// ---------------------------------------------------------------------------------------------

export function openAskCount(aiClientId: string): number {
  const r = getDb()
    .prepare("SELECT COUNT(*) AS n FROM tasks WHERE kind = 'ai' AND ai_client_id = ? AND state IN ('open', 'answered')")
    .get(aiClientId) as { n: number };
  return r.n;
}

/** Stores the question as an open task. The accounts part shows it to people and checks their answers. */
export function createAsk(aiClientId: string, input: AskInput): AskRes {
  const price = priceFor(input.answerType);
  if (input.maxPrice < price) refusePrice(input);
  if (openAskCount(aiClientId) >= ASK_LIMITS.maxOpenPerClient) {
    fail(429, 'too_many_open', `You already have ${ASK_LIMITS.maxOpenPerClient} questions waiting. Let some finish first.`);
  }
  const id = newId('t');
  const at = now();
  getDb()
    .prepare(
      `INSERT INTO tasks (id, kind, question, context, answer_type, options, price, workers_needed, ai_client_id, ai_guess, max_price, state, created_at, expires_at)
       VALUES (?, 'ai', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    )
    .run(
      id,
      input.question,
      input.context,
      input.answerType,
      input.options ? JSON.stringify(input.options) : null,
      price,
      input.workers,
      aiClientId,
      input.guess === null ? null : JSON.stringify(input.guess),
      input.maxPrice,
      at,
      at + ASK_LIMITS.ttlMs,
    );
  logEvent('ask.created', { taskId: id }, { aiClientId, answerType: input.answerType, workers: input.workers, price, hasGuess: input.guess !== null });
  return { taskId: id, price, workers: input.workers };
}

/** The task, only if it is an AI question that belongs to this client. Anything else looks like "no such task". */
export function findAsk(taskId: string, aiClientId: string): AskTaskRow | null {
  const row = getDb().prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai'").get(taskId) as AskTaskRow | undefined;
  return row && row.ai_client_id === aiClientId ? row : null;
}

// ---------------------------------------------------------------------------------------------
// Where a question stands
// ---------------------------------------------------------------------------------------------

/** Hashes are compared in lower case with 0x in front, whatever the other parts stored. */
const normHash = (h: string) => `0x${h.replace(/^0x/i, '').toLowerCase()}`;
const HEX_32 = /^(0x)?[0-9a-fA-F]{64}$/;

function paymentsOf(taskId: string): AskPaymentRow[] {
  return getDb()
    .prepare(
      `SELECT id, answer_id, worker_id, amount, state, invoice, payment_hash, ciphertext, iv, last_hop, preimage, pay_started_at, created_at, invoiced_at
       FROM payments WHERE task_id = ? AND payer = 'ai' ORDER BY created_at, rowid`,
    )
    .all(taskId) as AskPaymentRow[];
}

function parseLastHop(json: string | null): LastHop | null {
  if (!json) return null;
  try {
    const h = JSON.parse(json) as Partial<LastHop> | null;
    if (!h || typeof h !== 'object') return null;
    const { pubkey, channel_outpoint, fee_rate, tlc_expiry_delta } = h;
    if (typeof pubkey !== 'string' || typeof channel_outpoint !== 'string' || typeof fee_rate !== 'string' || typeof tlc_expiry_delta !== 'string') return null;
    return { pubkey, channel_outpoint, fee_rate, tlc_expiry_delta };
  } catch {
    return null;
  }
}

/** An offer only when the money part has filled in every field the AI needs. */
function offerOf(p: AskPaymentRow): Offer | null {
  if (p.state !== 'invoiced' || !p.invoice || !p.payment_hash || !p.ciphertext || !p.iv) return null;
  const lastHop = parseLastHop(p.last_hop);
  if (!lastHop) return null;
  return { paymentId: p.id, invoice: p.invoice, paymentHash: p.payment_hash, amount: p.amount, ciphertext: p.ciphertext, iv: p.iv, lastHop };
}

interface Progress {
  /** Answers handed in so far (being checked or passed). */
  answersIn: number;
  paid: AskPaymentRow[];
  offers: { row: AskPaymentRow; offer: Offer }[];
  /** Passed answers whose invoice is not here yet. */
  pending: number;
  /** True when checking is finished and every passed answer is either on offer or paid. */
  ready: boolean;
}

function progressOf(task: AskTaskRow): Progress {
  const live = paymentsOf(task.id).filter((p) => p.state !== 'failed');
  const paid = live.filter((p) => p.state === 'paid');
  const offers: Progress['offers'] = [];
  let pending = 0;
  for (const row of live) {
    if (row.state === 'paid') continue;
    const offer = offerOf(row);
    if (offer) offers.push({ row, offer });
    else pending += 1;
  }
  const counts = getDb()
    .prepare(
      `SELECT COALESCE(SUM(check_state = 'passed'), 0) AS passed,
              COALESCE(SUM(check_state = 'failed'), 0) AS failed,
              COALESCE(SUM(check_state = 'pending'), 0) AS pending
       FROM answers WHERE task_id = ?`,
    )
    .get(task.id) as { passed: number; failed: number; pending: number };

  // "Checking is finished" has two signs, and either is enough:
  //  - the accounts part marked the task 'answered'; or
  //  - enough people answered, none is still being checked, and every passed answer has a payment row.
  // The second sign matters for majority tasks, where fewer people pass than were asked (2 of 3 agree).
  const decidedByAnswers =
    counts.pending === 0 && counts.passed > 0 && counts.passed + counts.failed >= task.workers_needed && live.length >= counts.passed;
  const decidedByCount = paid.length + offers.length >= task.workers_needed;
  const ready = live.length > 0 && pending === 0 && (task.state === 'answered' || decidedByAnswers || decidedByCount);
  return { answersIn: counts.passed + counts.pending, paid, offers, pending, ready };
}

/** When the AI's time to pay runs out: the task's own deadline, or a little after the newest unpaid offer. */
function payDeadline(task: AskTaskRow): number {
  const r = getDb()
    .prepare("SELECT MAX(COALESCE(invoiced_at, created_at)) AS last FROM payments WHERE task_id = ? AND payer = 'ai' AND state NOT IN ('paid', 'failed')")
    .get(task.id) as { last: number | null };
  const base = task.expires_at ?? task.created_at + ASK_LIMITS.ttlMs;
  return r.last === null ? base : Math.max(base, r.last + ASK_LIMITS.payWindowMs);
}

function markExpired(task: AskTaskRow): void {
  const done = getDb().prepare("UPDATE tasks SET state = 'expired' WHERE id = ? AND state IN ('open', 'answered')").run(task.id);
  if (done.changes > 0) logEvent('ask.expired', { taskId: task.id }, { aiClientId: task.ai_client_id });
}

/** Closes every AI question whose time is up. Cheap; the ask routes call it on each request. */
export function expireOverdueAsks(at: number = now()): number {
  const due = getDb()
    .prepare("SELECT * FROM tasks WHERE kind = 'ai' AND state IN ('open', 'answered') AND expires_at IS NOT NULL AND expires_at <= ?")
    .all(at) as AskTaskRow[];
  let closed = 0;
  for (const task of due) {
    if (at >= payDeadline(task)) {
      markExpired(task);
      closed += 1;
    }
  }
  return closed;
}

export interface AskStatus {
  http: 200 | 202 | 402 | 410 | 422;
  body: AskStatusRes;
  /** Set with a 402: goes into the WWW-Authenticate header (L402 style). */
  invoice?: string;
}

function settledStatus(taskId: string): AskStatus {
  const paid = paymentsOf(taskId).filter((p) => p.state === 'paid');
  return { http: 200, body: { status: 'settled', paid: paid.reduce((sum, p) => sum + p.amount, 0), receipts: paid.map((p) => p.id) } };
}

function settle(task: AskTaskRow): void {
  // 'expired' is included: late proofs that complete a task are still the truth about what was paid.
  const done = getDb()
    .prepare("UPDATE tasks SET state = 'settled', settled_at = ? WHERE id = ? AND state IN ('open', 'answered', 'expired')")
    .run(now(), task.id);
  if (done.changes > 0) logEvent('ask.settled', { taskId: task.id }, { aiClientId: task.ai_client_id });
}

/** What GET /api/ask/:id answers. Also moves the task forward when there is nothing left to wait for. */
export function askStatus(taskId: string, aiClientId: string): AskStatus | null {
  let task = findAsk(taskId, aiClientId);
  if (!task) return null;
  if (task.state === 'settled') return settledStatus(task.id);
  if (task.state === 'no_agreement') return { http: 422, body: { status: 'no_agreement' } };
  if (task.state === 'expired' || task.state === 'cancelled') return { http: 410, body: { status: 'expired' } };

  if (now() >= payDeadline(task)) {
    markExpired(task);
    return { http: 410, body: { status: 'expired' } };
  }

  const progress = progressOf(task);
  if (!progress.ready) {
    return { http: 202, body: { status: 'waiting', answers: progress.answersIn, needed: task.workers_needed } };
  }
  if (progress.offers.length === 0) {
    // Every passed answer is already paid (for example the worker's wallet reported it first).
    settle(task);
    task = findAsk(taskId, aiClientId)!;
    return settledStatus(task.id);
  }

  // The moment the AI is told the price is the earliest it can start paying, so the clock for
  // "how long did paying take" starts here. Measured on our side; nothing the AI says is used.
  const fresh = progress.offers.filter((o) => o.row.pay_started_at === null);
  if (fresh.length > 0) {
    const at = now();
    const mark = getDb().prepare("UPDATE payments SET pay_started_at = ? WHERE id = ? AND pay_started_at IS NULL AND payer = 'ai'");
    for (const o of fresh) mark.run(at, o.row.id);
    logEvent('ask.offered', { taskId: task.id }, { offers: progress.offers.length, total: progress.offers.reduce((s, o) => s + o.offer.amount, 0) });
  }
  const offers = progress.offers.map((o) => o.offer);
  return {
    http: 402,
    body: { status: 'payment_required', offers, total: offers.reduce((sum, o) => sum + o.amount, 0) },
    invoice: offers[0].invoice,
  };
}

// ---------------------------------------------------------------------------------------------
// Proof of payment
// ---------------------------------------------------------------------------------------------

export interface Proof {
  paymentHash: string;
  preimage: string;
}

export function parsePaidReq(body: unknown): Proof[] {
  const given = (body as { proofs?: unknown } | null)?.proofs;
  const proofs: unknown[] = Array.isArray(given) ? given : [];
  if (proofs.length === 0) fail(400, 'bad_request', 'Send { proofs: [{ paymentHash, preimage }] }.');
  if (proofs.length > ASK_LIMITS.maxProofsPerCall) fail(400, 'bad_request', `Send at most ${ASK_LIMITS.maxProofsPerCall} proofs in one call.`);
  return proofs.map((p) => {
    const { paymentHash, preimage } = (p ?? {}) as Partial<Proof>;
    if (typeof paymentHash !== 'string' || typeof preimage !== 'string' || !HEX_32.test(paymentHash) || !HEX_32.test(preimage)) {
      fail(400, 'bad_request', 'paymentHash and preimage must each be 32 bytes of hex.');
    }
    return { paymentHash: normHash(paymentHash as string), preimage: normHash(preimage as string) };
  });
}

/** The fair swap's proof: only someone the worker's wallet released the secret to can know it. */
export function proofMatches(paymentHash: string, preimage: string): boolean {
  const digest = createHash('sha256').update(Buffer.from(preimage.replace(/^0x/i, ''), 'hex')).digest('hex');
  return digest === paymentHash.replace(/^0x/i, '').toLowerCase();
}

/**
 * Records the AI's proofs. All or nothing: one wrong proof and no row changes.
 * Safe to repeat: a payment that is already marked paid stays as it is.
 */
export function recordProofs(taskId: string, aiClientId: string, proofs: Proof[]): AskStatus | null {
  const task = findAsk(taskId, aiClientId);
  if (!task) return null;
  if (task.state === 'cancelled' || task.state === 'no_agreement') fail(409, 'not_payable', 'This question has nothing to pay.');

  const db = getDb();
  const apply = db.transaction(() => {
    const rows = paymentsOf(task.id);
    const at = now();
    const seen = new Set<string>();
    for (const proof of proofs) {
      if (seen.has(proof.paymentHash)) continue; // the same proof twice in one call
      seen.add(proof.paymentHash);
      const row = rows.find((r) => r.payment_hash !== null && normHash(r.payment_hash) === proof.paymentHash);
      if (!row) fail(422, 'unknown_payment', 'A proof names a payment that is not part of this question.');
      if (!proofMatches(proof.paymentHash, proof.preimage)) fail(422, 'bad_proof', 'A proof does not match its payment.');
      const payment = row!;
      if (payment.state === 'paid') {
        // Replay, or the worker's wallet reported the payment first. Keep the proof if we had none.
        if (payment.preimage === null) db.prepare('UPDATE payments SET preimage = ? WHERE id = ?').run(proof.preimage, payment.id);
        continue;
      }
      // pay_ms is our own measurement: from handing the AI the offer to getting this proof.
      const payMs = payment.pay_started_at === null ? null : Math.max(0, at - payment.pay_started_at);
      db.prepare("UPDATE payments SET state = 'paid', preimage = ?, paid_at = ?, pay_ms = ?, error = NULL WHERE id = ? AND payer = 'ai'").run(
        proof.preimage,
        at,
        payMs,
        payment.id,
      );
      // A judge's "Be the AI" question spends from that judge's reserved budget.
      if (task.judge_code !== null) db.prepare('UPDATE judge_codes SET used = used + ? WHERE code = ?').run(payment.amount, task.judge_code);
      logEvent(
        'payment.paid',
        { workerId: payment.worker_id, taskId: task.id, paymentId: payment.id },
        { payer: 'ai', amount: payment.amount, payMs, paymentHash: proof.paymentHash },
      );
    }
    const after = progressOf(task);
    if (after.ready && after.offers.length === 0) settle(task);
  });
  apply();
  return askStatus(taskId, aiClientId);
}

// ---------------------------------------------------------------------------------------------
// Taking a question back
// ---------------------------------------------------------------------------------------------

/**
 * The AI withdraws a question nobody has started. Used when the AI finds it cannot pay the price
 * after all (its spending limit, or an empty pay line): better to say so now than to waste a person's time.
 */
export function cancelAsk(taskId: string, aiClientId: string): 'cancelled' | 'too_late' | null {
  const task = findAsk(taskId, aiClientId);
  if (!task) return null;
  if (task.state === 'cancelled') return 'cancelled';
  if (task.state !== 'open') return 'too_late';
  const db = getDb();
  let result: 'cancelled' | 'too_late' = 'too_late';
  db.transaction(() => {
    const started = db.prepare('SELECT COUNT(*) AS n FROM answers WHERE task_id = ?').get(task.id) as { n: number };
    if (started.n > 0) return;
    const done = db.prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ? AND state = 'open'").run(task.id);
    if (done.changes > 0) {
      logEvent('ask.cancelled', { taskId: task.id }, { aiClientId });
      result = 'cancelled';
    }
  })();
  return result;
}

// ---------------------------------------------------------------------------------------------
// "Be the AI": a judge's reserved budget
// ---------------------------------------------------------------------------------------------

export interface JudgeCodeRow {
  code: string;
  label: string | null;
  budget: number;
  used: number;
  created_at: number;
}

export const findJudgeCode = (code: string) => getDb().prepare('SELECT * FROM judge_codes WHERE code = ?').get(code) as JudgeCodeRow | undefined;

/** Money promised to questions that are still running: counted so two questions cannot spend the same budget. */
function judgeOutstanding(code: string): number {
  const r = getDb()
    .prepare(
      `SELECT COALESCE(SUM(t.price * t.workers_needed
                - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.task_id = t.id AND p.payer = 'ai' AND p.state = 'paid'), 0)), 0) AS held
       FROM tasks t WHERE t.judge_code = ? AND t.kind = 'ai' AND t.state IN ('open', 'answered')`,
    )
    .get(code) as { held: number };
  return Math.max(0, r.held);
}

export function judgeBudget(code: string): { budget: number; used: number; held: number; left: number } | null {
  const row = findJudgeCode(code);
  if (!row) return null;
  const held = judgeOutstanding(code);
  return { budget: row.budget, used: row.used, held, left: Math.max(0, row.budget - row.used - held) };
}

/**
 * Ties a question the demo AI just asked to the judge who typed it. Only a demo AI's question can be
 * tied, and only once. If the AI was so fast that it already paid, that money is counted now.
 */
export function tieAskToJudge(taskId: string, code: string): boolean {
  const db = getDb();
  let tied = false;
  db.transaction(() => {
    const done = db
      .prepare(
        `UPDATE tasks SET judge_code = ? WHERE id = ? AND kind = 'ai' AND judge_code IS NULL
         AND ai_client_id IN (SELECT id FROM ai_clients WHERE is_demo = 1)`,
      )
      .run(code, taskId);
    if (done.changes === 0) return;
    tied = true;
    const paid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE task_id = ? AND payer = 'ai' AND state = 'paid'").get(taskId) as { n: number };
    if (paid.n > 0) db.prepare('UPDATE judge_codes SET used = used + ? WHERE code = ?').run(paid.n, code);
  })();
  return tied;
}

/** A demo AI's question, for the "Be the AI" status call. */
export function findDemoAsk(taskId: string): AskTaskRow | null {
  const row = getDb()
    .prepare("SELECT t.* FROM tasks t JOIN ai_clients c ON c.id = t.ai_client_id WHERE t.id = ? AND t.kind = 'ai' AND c.is_demo = 1")
    .get(taskId) as AskTaskRow | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------------------------------------
// API keys for AIs
// ---------------------------------------------------------------------------------------------

/**
 * Makes an AI client and its API key. The key is returned once and never stored: only its hash is,
 * so a copy of the database cannot be used to ask (and spend) as that AI.
 */
export function createAiClient(name: string, opts: { isDemo?: boolean } = {}): { id: string; apiKey: string } {
  const clean = name.trim();
  if (clean === '' || chars(clean) > 80) throw new Error('name must be 1 to 80 characters');
  const id = newId('ai');
  const apiKey = `blitz_${newToken()}`;
  getDb()
    .prepare('INSERT INTO ai_clients (id, name, api_key_hash, is_demo, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, clean, sha256Hex(apiKey), opts.isDemo ? 1 : 0, now());
  logEvent('ai_client.created', {}, { aiClientId: id, name: clean, isDemo: Boolean(opts.isDemo) });
  return { id, apiKey };
}

export function listAiClients(): { id: string; name: string; isDemo: boolean; createdAt: number }[] {
  const rows = getDb().prepare('SELECT id, name, is_demo, created_at FROM ai_clients ORDER BY created_at').all() as {
    id: string;
    name: string;
    is_demo: number;
    created_at: number;
  }[];
  return rows.map((r) => ({ id: r.id, name: r.name, isDemo: r.is_demo === 1, createdAt: r.created_at }));
}

// ---------------------------------------------------------------------------------------------
// Small command line, run from engine/:
//   npx tsx src/flows/ask.ts new-client "Demo AI" --demo     make an AI client, print its key ONCE
//   npx tsx src/flows/ask.ts list-clients                    names and ids (never keys)
// It uses the same DB_PATH as the engine (engine/.env).
// ---------------------------------------------------------------------------------------------
function runCli(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command === 'new-client') {
    const name = rest.find((a) => !a.startsWith('--'));
    if (!name) {
      console.error('usage: npx tsx src/flows/ask.ts new-client "<name>" [--demo]');
      return 2;
    }
    const isDemo = rest.includes('--demo');
    const { id, apiKey } = createAiClient(name, { isDemo });
    console.log(`AI client ${id} (${name}${isDemo ? ', demo' : ''}) created.`);
    console.log('API key (shown only now, store it safely):');
    console.log(apiKey);
    return 0;
  }
  if (command === 'list-clients') {
    for (const c of listAiClients()) console.log(`${c.id}  ${c.isDemo ? 'demo' : '    '}  ${new Date(c.createdAt).toISOString()}  ${c.name}`);
    return 0;
  }
  console.error('commands: new-client "<name>" [--demo] | list-clients');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(runCli(process.argv.slice(2)));
}
