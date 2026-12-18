// askHuman: ask, wait, check the price, pay, unlock, prove. One call.
//
// The flow is the one we tested end to end on testnet in spike/ai-test/t3_ask_human.mjs:
//   1. POST the question. The server answers with its price per worker.
//   2. Poll. While people answer the server says 202; when enough checked answers have an invoice it says 402.
//   3. For EACH invoice, on the AI's own node: read it, refuse it if it costs more than maxPrice or is
//      not the invoice the offer described, ask the spending limit, then pay it with a routing hint.
//   4. Paying returns the payment's secret. The secret opens the locked answer (the fair swap).
//   5. The opened answer is kept only if it is a valid value for the question. Anything else is thrown away.
//   6. Send the secrets back as proof, so the workers' receipts are final.
//      A photo question: only now fetch each photo, and keep it only if it matches the fingerprint that was
//      inside the locked answer.
//   7. Several workers, and something is still unpaid: a payment failed after another went through (so
//      there is no majority yet), or the server still lists offers after our proofs (an invoice that came
//      in while we were paying). Ask again for what is unpaid and pay it, at most twice more.
//
// Rule for this file: nothing a worker or the server wrote as text may reach the caller. The result
// holds reason words, numbers, ids that look like ids, and one answer value. A photo question adds the
// photos themselves (image bytes, checked against the lock). That is all.
import { agreedAnswer, isAnswerType, isSafeId, isValidAnswer } from '../answers.ts';
import { ServerUnreachableError, type BlitzApi, type PaidReply, type StatusReply } from '../api.ts';
import type { SpendingLimit } from '../limit.ts';
import { NodeRpcError, NodeUnreachableError, type FiberNode, type PaymentInfo } from '../node-rpc.ts';
import { createHash } from 'node:crypto';
import { acceptAnswer, lockedPhoto, secretMatchesHash, unlock } from '../unlock.ts';
import { CONFIDENCE, NEAR_RADIUS, SIGNOFF_DEADLINE, isLanguageCode, type AnswerValue, type AskReq, type CoinId, type Offer, mostPaidFor } from '../wire.ts';
import { coinInvoiceUdt } from '../coin.ts';
import { isDistance, isSha256, judgeInvoice, parseOffer } from './offer.ts';
import { REASON_TEXT, REFUSALS, type AskNo, type AskQuestion, type AskResult, type HumanPhoto, type Reason, type Receipt, type Step, type StepCode } from './types.ts';

export interface AskDeps {
  api: BlitzApi;
  /** The AI's own Fiber node; null for a prepaid key, which needs none. */
  node: FiberNode | null;
  limit: SpendingLimit;
  /** The most one payment may cost in routing fees (shannons). */
  maxFee: number;
  /** The money invoices must be in. Default 'Fibt' (testnet: practice money). null turns the check off. */
  currency?: string | null;
  /** The coin the AI pays in, its pay line's coin. Default 'ckb'. */
  coin?: CoinId;
}

export interface AskOptions {
  /** Called for every step as it happens (for a live timeline). Must not throw. */
  onStep?: (step: Step) => void;
  /** Called with details that are for logs only (node error text and the like). Never shown to a model. */
  onDebug?: (line: string) => void;
  signal?: AbortSignal;
  /** How often to ask the server "is it ready?" while waiting (ms). Default 400. */
  pollMs?: number;
  /** How often to ask the node "is it paid?" (ms). Default 50. */
  payPollMs?: number;
  /** Give up waiting for people after this long (ms). Default 40 minutes; the server gives up at 30. */
  waitTimeoutMs?: number;
  /** Give up waiting for one payment after this long (ms). Default 60 s. */
  payTimeoutMs?: number;
}

type PayOutcome = { kind: 'paid'; preimage: string; fee: number; payMs: number } | { kind: 'failed' } | { kind: 'unknown' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MAX_SERVER_FAILURES_IN_A_ROW = 20;
/** A stated hub fee above this share of the price is not a fee, it is a second price: refused. The server's own top is 30%. */
const MAX_FEE_SHARE = 0.3;
/** After a failed payment on a several-worker question: how many more rounds of paying, and how long to wait for each offer list. */
const MAX_RETRY_ROUNDS = 2;
const RETRY_WAIT_MS = 30_000;

/** The same rules the server applies, checked here first so a bad question never leaves the program. */
function questionProblem(q: AskQuestion): boolean {
  if (typeof q.question !== 'string' || q.question.trim().length < 3 || q.question.trim().length > 500) return true;
  if (q.context !== undefined && (typeof q.context !== 'string' || q.context.length > 2000)) return true;
  if (!isAnswerType(q.answerType)) return true;
  if (!Number.isSafeInteger(q.maxPrice) || q.maxPrice <= 0) return true;
  if (q.workers !== undefined && q.workers !== 1 && q.workers !== 3) return true;
  if (q.needConfidence !== undefined) {
    if (typeof q.needConfidence !== 'number' || !(q.needConfidence >= CONFIDENCE.min && q.needConfidence <= CONFIDENCE.max)) return true;
    if (q.workers !== undefined || q.purpose === 'signoff') return true;
  }
  if (q.maxBudget !== undefined && (q.needConfidence === undefined || !Number.isSafeInteger(q.maxBudget) || q.maxBudget <= 0)) return true;
  if (q.idempotencyKey !== undefined && (typeof q.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(q.idempotencyKey))) return true;
  if (q.answerType === 'choice') {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) return true;
    if (q.options.some((o) => typeof o !== 'string' || o.trim() === '' || o.trim().length > 80)) return true;
  } else if (q.options !== undefined) return true;
  if (q.guess !== undefined && !isValidAnswer(q.answerType, q.guess, q.options?.length ?? 0)) return true;
  if (q.language !== undefined && !isLanguageCode(q.language)) return true;
  if (q.purpose !== undefined && q.purpose !== 'question' && q.purpose !== 'signoff') return true;
  if (q.purpose === 'signoff') {
    if (q.answerType !== 'yes_no') return true;
    const d = q.deadlineSeconds;
    if (d !== undefined && (!Number.isSafeInteger(d) || d < SIGNOFF_DEADLINE.minSeconds || d > SIGNOFF_DEADLINE.maxSeconds)) return true;
  } else if (q.deadlineSeconds !== undefined) {
    // "Buy until sure" may say how long people are asked (30 s to 30 min).
    const d = q.deadlineSeconds;
    if (q.needConfidence === undefined || !Number.isSafeInteger(d) || d < SIGNOFF_DEADLINE.minSeconds || d > 1800) return true;
  }
  if (q.pool !== undefined && q.pool !== 'crowd' && q.pool !== 'mine' && q.pool !== 'mine_then_crowd') return true;
  if (q.public !== undefined && typeof q.public !== 'boolean') return true;
  if (q.photo !== undefined && typeof q.photo !== 'boolean') return true;
  if (q.photo === true && q.purpose === 'signoff') return true;
  if (q.near !== undefined) {
    const n = q.near;
    if (n === null || typeof n !== 'object') return true;
    if (!Number.isFinite(n.lat) || Math.abs(n.lat) > 90 || !Number.isFinite(n.lng) || Math.abs(n.lng) > 180) return true;
    if (!Number.isSafeInteger(n.radiusM) || n.radiusM < NEAR_RADIUS.minM || n.radiusM > NEAR_RADIUS.maxM) return true;
  }
  return false;
}

const sha256Of = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export async function askHuman(q: AskQuestion, deps: AskDeps, opts: AskOptions = {}): Promise<AskResult> {
  const { api, node, limit, maxFee } = deps;
  const currency = deps.currency === undefined ? 'Fibt' : deps.currency;
  const coin: CoinId = deps.coin ?? 'ckb';
  const udtScriptHex = coinInvoiceUdt(coin);
  const startedAt = Date.now();
  const pollMs = opts.pollMs ?? 400;
  const payPollMs = opts.payPollMs ?? 50;
  const waitTimeoutMs = opts.waitTimeoutMs ?? 40 * 60_000;
  const payTimeoutMs = opts.payTimeoutMs ?? 60_000;

  let taskId: string | null = null;
  const payments: Receipt[] = [];
  let proofSent = false;

  const emit = (step: StepCode, data: Omit<Step, 'step' | 'at'> = {}) => {
    try {
      opts.onStep?.({ step, at: Date.now(), ...data });
    } catch {
      // A broken listener must not break a payment in progress.
    }
  };
  const debug = (line: string) => {
    try {
      opts.onDebug?.(line);
    } catch {
      // same
    }
  };
  const totals = () => ({
    taskId,
    paid: payments.reduce((s, p) => s + p.amount, 0),
    fee: payments.reduce((s, p) => s + p.fee, 0),
    payMs: payments.length > 0 ? payments.reduce((s, p) => s + p.payMs, 0) : null,
    receipts: payments.map((p) => p.paymentId),
    payments: [...payments],
    proofSent,
    totalMs: Date.now() - startedAt,
  });
  const no = (reason: Reason, extra: { requiredPrice?: number } = {}): AskNo => {
    emit(REFUSALS.has(reason) ? 'refused' : 'failed', { reason });
    emit('done', { ok: false });
    return { ok: false, reason, message: REASON_TEXT[reason], ...totals(), ...extra };
  };
  /** Take the question back so nobody works on something that will not be paid. Best effort. */
  const takeBack = async () => {
    if (taskId === null) return;
    try {
      await api.cancel(taskId);
    } catch {
      // The server is unreachable; the question will expire by itself.
    }
  };

  if (typeof maxFee !== 'number' || !Number.isSafeInteger(maxFee) || maxFee < 0) throw new Error('maxFee must be a whole number of shannons');
  if (questionProblem(q)) return no('bad_request');
  const sure = q.needConfidence !== undefined;
  // "Buy until sure": the most people this program will ever pay for the question, worked out here from its own
  // budget. The server's number is only accepted when it is not above this one. Without maxBudget the budget is
  // maxPrice for the most people ever asked, plus our fee on each (the same rule as the server's planAsk): the fee
  // is known only from the server's reply, and is checked against MAX_FEE_SHARE before it is used.
  const budgetWith = (fee: number) => q.maxBudget ?? (q.maxPrice + fee) * CONFIDENCE.maxWorkers;
  let workers: number = q.workers ?? 1;
  /** The most people that may be paid: `workers` for a plain question. */
  let payCap = workers;
  /** How sure the server says the answer is; filled in from its replies. */
  /** Our hub's fee on one paid answer, as the server stated it when it took the question. Checked below; 0 when none. */
  let hubFee = 0;
  let surety: { confidence: number; confidenceReached: boolean; asked: number } | null = null;
  const noteSure = (r: { confidence: number | null; confidenceReached: boolean | null; asked: number | null }) => {
    if (sure && r.confidence !== null && r.confidenceReached !== null) surety = { confidence: r.confidence, confidenceReached: r.confidenceReached, asked: r.asked ?? 0 };
  };
  /** The answer the paid answers stand for. Plain question: the majority of the people asked. "Buy until sure": the
   *  server only charges for the answers that agree, so they must all be the same one. */
  const agreedOf = (values: AnswerValue[]) => {
    if (!sure) return agreedAnswer(values, workers);
    const top = agreedAnswer(values, 1);
    return top !== null && top.votes === values.length ? top : null;
  };
  const optionCount = q.options?.length ?? 0;

  // ---- 1. ask ----
  const req: AskReq = { question: q.question, answerType: q.answerType, maxPrice: q.maxPrice };
  if (coin !== 'ckb') req.coin = coin;
  if (q.context !== undefined && q.context.trim() !== '') req.context = q.context;
  if (q.options !== undefined) req.options = q.options;
  if (q.workers !== undefined) req.workers = q.workers;
  if (q.needConfidence !== undefined) req.needConfidence = q.needConfidence;
  if (q.maxBudget !== undefined) req.maxBudget = q.maxBudget;
  if (q.idempotencyKey !== undefined) req.idempotencyKey = q.idempotencyKey;
  if (q.guess !== undefined) req.guess = q.guess;
  if (q.language !== undefined) req.language = q.language;
  if (q.purpose === 'signoff') req.purpose = 'signoff';
  if (q.pool !== undefined) req.pool = q.pool;
  if (q.public !== undefined) req.public = q.public;
  if (q.deadlineSeconds !== undefined) req.deadlineSeconds = q.deadlineSeconds;
  if (q.photo === true) req.photo = true;
  if (q.near !== undefined) req.near = { lat: q.near.lat, lng: q.near.lng, radiusM: q.near.radiusM };
  const wantPhoto = q.photo === true;
  /** Paid answers that came with a photo fingerprint, and how far each paid person was. */
  const proofs: Omit<HumanPhoto, 'bytes'>[] = [];
  const distances: number[] = [];

  /** Fetches each paid answer's photo and keeps it only if it is the one the lock named. */
  const fetchPhotos = async (): Promise<HumanPhoto[]> => {
    const out: HumanPhoto[] = [];
    for (const [index, p] of proofs.entries()) {
      let bytes: Uint8Array | null = null;
      for (let attempt = 0; attempt < 3 && bytes === null; attempt += 1) {
        if (attempt > 0) await sleep(500 * attempt);
        const got = await api.photo(taskId as string, p.paymentId);
        if (got !== null && sha256Of(got) === p.sha256) bytes = got;
      }
      emit('photo', { index, ok: bytes !== null });
      out.push({ ...p, bytes });
    }
    return out;
  };
  /** What a photo or a place question adds to a good result. */
  const evidence = async () => ({
    ...(wantPhoto ? { photos: await fetchPhotos() } : {}),
    ...(q.near === undefined ? {} : { distancesM: [...distances] }),
  });

  let price: number;
  let prepaid = false;
  try {
    const reply = await api.ask(req);
    if (reply.kind === 'refused') return no(reply.reason, reply.requiredPrice === null ? {} : { requiredPrice: reply.requiredPrice });
    taskId = reply.taskId;
    price = reply.price;
    prepaid = reply.prepaid;
    const est = reply.estimate;
    emit('asked', {
      taskId,
      price,
      workers: reply.workers,
      ...(q.needConfidence === undefined ? {} : { need: q.needConfidence }),
      ...(est ? { online: est.online, demoOnline: est.demoOnline, ...(est.usualMs === null ? {} : { usualMs: est.usualMs }) } : {}),
    });
    // The price is a number of units: in another coin it would be a different amount of money.
    // The fee the server states is added to what one payment may cost in fees, so it is checked first: it is a
    // share of the price (never above MAX_FEE_SHARE of it), or this program does not pay.
    if (reply.coin !== coin || reply.fee > Math.ceil(reply.price * MAX_FEE_SHARE)) {
      await takeBack();
      return no('server_error');
    }
    hubFee = reply.fee;
    if (sure) {
      // The server says how many people it starts with and the most it may ask; neither may be above our budget.
      const most = Math.min(CONFIDENCE.maxWorkers, Math.floor(budgetWith(reply.fee) / (reply.price + reply.fee)));
      if (reply.maxWorkers === null || reply.maxWorkers < 1 || reply.maxWorkers > most || reply.workers < 1 || reply.workers > reply.maxWorkers) {
        await takeBack();
        return no('server_error');
      }
      workers = reply.workers;
      payCap = reply.maxWorkers;
    } else if (reply.workers !== workers) {
      await takeBack();
      return no('server_error');
    }
  } catch (e) {
    if (e instanceof ServerUnreachableError) return no('server_unreachable');
    throw e;
  }

  // ---- 2. can the quoted price be paid at all? If not, say so now, before a person spends time on it. ----
  if (price > q.maxPrice) {
    await takeBack();
    return no('price_above_max');
  }
  // A majority question may ask 5 people when they disagree but pays only those that agree (the most the server
  // holds for it), so the limit is checked for that many; with its own node the AI also checks each invoice.
  const mostPaid = sure ? payCap : mostPaidFor(workers, q.answerType);
  /** The most one payment may cost on top of the price: routing, plus the hub's stated fee. */
  const feeCap = maxFee + hubFee;
  const quoteRefusal = limit.check(Array<number>(mostPaid).fill(price), prepaid ? hubFee : feeCap);
  if (quoteRefusal) {
    await takeBack();
    return no(quoteRefusal);
  }
  if (prepaid) return prepaidRest();
  if (node === null) {
    await takeBack();
    return no('needs_node');
  }
  try {
    const line = await node.payLine(coin);
    if (!line.ready || line.balance < BigInt(workers) * BigInt(price + feeCap)) {
      await takeBack();
      return no('not_enough_money');
    }
  } catch (e) {
    debug(`pay line check: ${e instanceof Error ? e.message : String(e)}`);
    await takeBack();
    return no('wallet_offline');
  }

  // ---- 3. wait for people ----
  let rawOffers: unknown[] = [];
  let offersTotal = 0;
  let lastAnswers = -1;
  let failuresInARow = 0;
  for (;;) {
    if (opts.signal?.aborted) {
      await takeBack();
      return no('aborted');
    }
    let reply: StatusReply | null = null;
    try {
      reply = await api.status(taskId);
    } catch (e) {
      if (!(e instanceof ServerUnreachableError)) throw e;
    }
    if (reply === null || reply.kind === 'server_error') {
      // One bad answer is a hiccup; many in a row is an outage.
      failuresInARow += 1;
      if (failuresInARow >= MAX_SERVER_FAILURES_IN_A_ROW) return no(reply === null ? 'server_unreachable' : 'server_error');
    } else {
      failuresInARow = 0;
      if (reply.kind === 'offers') {
        rawOffers = reply.offers;
        offersTotal = reply.total;
        noteSure(reply);
        break;
      }
      if (reply.kind === 'waiting') {
        if (reply.answers !== lastAnswers) {
          lastAnswers = reply.answers;
          emit('waiting', { answers: reply.answers, needed: reply.needed, ...(reply.confidence === undefined ? {} : { confidence: reply.confidence }) });
        }
      } else if (reply.kind === 'expired') return no('expired');
      else if (reply.kind === 'no_agreement') return no('no_agreement');
      else if (reply.kind === 'settled') return no('already_settled');
      else if (reply.kind === 'unauthorized') return no('unauthorized');
      else return no('server_error'); // not_found: the server forgot a task it just gave us
    }
    if (Date.now() - startedAt > waitTimeoutMs) {
      await takeBack();
      return no('wait_timeout');
    }
    await sleep(pollMs);
  }
  // Cancelled while the answers came in (an MCP client gave up, say): paying now would buy an answer nobody
  // reads, and the caller may ask and pay again. Workers who already passed are paid by our server when the
  // question runs out of time.
  if (opts.signal?.aborted) {
    await takeBack();
    return no('aborted');
  }

  return nodeRest(node, rawOffers, offersTotal);

  /**
   * A prepaid question: our hub pays the workers from this key's balance, so there is nothing to pay here.
   * The answers come back with 'settled'; each is still checked, and the majority rule is the same.
   */
  async function prepaidRest(): Promise<AskResult> {
    let lastAnswers = -1;
    let failuresInARow = 0;
    for (;;) {
      if (opts.signal?.aborted) {
        await takeBack();
        return no('aborted');
      }
      let reply: StatusReply | null = null;
      try {
        reply = await api.status(taskId as string);
      } catch (e) {
        if (!(e instanceof ServerUnreachableError)) throw e;
      }
      if (reply === null || reply.kind === 'server_error') {
        failuresInARow += 1;
        if (failuresInARow >= MAX_SERVER_FAILURES_IN_A_ROW) return no(reply === null ? 'server_unreachable' : 'server_error');
      } else {
        failuresInARow = 0;
        if (reply.kind === 'settled') {
          if (reply.answers === null) return no('server_error');
          noteSure(reply);
          const valid: AnswerValue[] = [];
          for (const [i, v] of reply.answers.entries()) {
            if (!isValidAnswer(q.answerType, v, optionCount)) continue;
            const photo = reply.photos[i];
            const paymentId = reply.receipts[i];
            // A photo was asked for: an answer without one is not the answer that was bought.
            if (wantPhoto && (!isSha256(photo) || paymentId === undefined)) continue;
            if (wantPhoto) proofs.push({ paymentId: paymentId as string, sha256: photo as string, answer: v });
            const d = reply.distances[i];
            if (isDistance(d)) distances.push(d);
            valid.push(v);
          }
          // What was charged counts against this program's own limit too, as a payment would.
          if (reply.paid > 0) limit.record(reply.paid);
          // The server reports the total and the fee inside it; both are booked on the first receipt so the sums are right.
          reply.receipts.forEach((id, i) => payments.push({ paymentId: id, amount: i === 0 ? reply.paid - reply.fee : 0, fee: i === 0 ? reply.fee : 0, payMs: 0 }));
          emit('charged', { count: reply.receipts.length, total: reply.paid });
          const agreed = agreedOf(valid);
          // "Buy until sure" without the server's word on how sure: not the answer that was asked for.
          if (sure && surety === null) return no('server_error');
          if (!agreed) return no(valid.length < reply.answers.length ? 'answer_discarded' : 'no_majority');
          if (!isSafeId(taskId)) return no('server_error');
          const extra = await evidence();
          emit('done', { ok: true });
          const sums = totals();
          return { ok: true, ...sums, payMs: 0, taskId: taskId as string, answer: agreed.value, answerType: q.answerType, votes: agreed.votes, workers: sure ? (surety!.asked || valid.length) : workers, ...(sure ? surety! : {}), ...extra };
        }
        if (reply.kind === 'waiting') {
          if (reply.answers !== lastAnswers) {
            lastAnswers = reply.answers;
            emit('waiting', { answers: reply.answers, needed: reply.needed, ...(reply.confidence === undefined ? {} : { confidence: reply.confidence }) });
          }
        } else if (reply.kind === 'expired') return no('expired');
        else if (reply.kind === 'no_agreement') return no('no_agreement');
        else if (reply.kind === 'unauthorized') return no('unauthorized');
        else return no('server_error'); // offers for a prepaid question, or not_found
      }
      if (Date.now() - startedAt > waitTimeoutMs) {
        await takeBack();
        return no('wait_timeout');
      }
      await sleep(pollMs);
    }
  }

  async function nodeRest(node: FiberNode, rawOffers: unknown[], offersTotal: number): Promise<AskResult> {
  /** Polls for the offers still unpaid after a failed payment. null when there are none to retry. */
  const unpaidOffers = async (): Promise<unknown[] | null> => {
    const until = Date.now() + RETRY_WAIT_MS;
    while (Date.now() < until && !opts.signal?.aborted) {
      await sleep(pollMs);
      let reply: StatusReply | null = null;
      try {
        reply = await api.status(taskId as string);
      } catch (e) {
        if (!(e instanceof ServerUnreachableError)) throw e;
      }
      if (reply?.kind === 'offers') {
        offersTotal = reply.total;
        noteSure(reply);
        return reply.offers;
      }
      if (reply !== null && reply.kind !== 'waiting' && reply.kind !== 'server_error') return null;
    }
    return null;
  };

  const secrets: { paymentHash: string; preimage: string }[] = [];
  const answers: AnswerValue[] = [];
  // Kept in one object because they are changed inside the locked section below.
  const tally: { discarded: number; failed: number; payProblem: Reason | null; proofReply: PaidReply | null } = {
    discarded: 0,
    failed: 0,
    payProblem: null,
    proofReply: null,
  };
  const paidIds = new Set<string>();

  /** Checks every offer, then pays them. Offers already paid in an earlier round are left out. Returns a refusal, or null. */
  const payRound = async (raw: unknown[], firstRound: boolean): Promise<Reason | null> => {
    // ---- 4. the offers: check every one before paying any ----
    emit('offer', { count: raw.length, total: offersTotal });
    if (raw.length === 0) return 'server_error';
    const offers: Offer[] = [];
    for (const item of raw) {
      const offer = parseOffer(item);
      if (!offer) return 'offer_invalid';
      // The same invoice twice would be one answer sold twice.
      if (offers.some((o) => o.paymentHash === offer.paymentHash || o.paymentId === offer.paymentId)) return 'offer_invalid';
      if (!paidIds.has(offer.paymentId)) offers.push(offer);
    }
    // The AI agreed to pay at most `workers` people. More invoices than that is not what was asked.
    if (offers.length + paidIds.size > payCap) return 'too_many_offers';
    if (offers.length === 0) return firstRound ? 'server_error' : null;

    // From here to the last payment nothing else may spend: check, pay and record are one unit.
    const refusal = await limit.exclusive(async (): Promise<Reason | null> => {
      for (const [index, offer] of offers.entries()) {
        let reason: Reason | null;
        try {
          reason = judgeInvoice(offer, await node.parseInvoice(offer.invoice), { maxPrice: q.maxPrice, currency, udtScriptHex });
        } catch (e) {
          debug(`parse_invoice: ${e instanceof Error ? e.message : String(e)}`);
          // The node could not read it: not an invoice. The node not answering is our own problem.
          reason = e instanceof NodeUnreachableError ? 'wallet_offline' : 'offer_invalid';
        }
        if (reason) return reason;
        emit('checked', { index, amount: offer.amount });
      }
      const amounts = offers.map((o) => o.amount);
      const limitRefusal = limit.check(amounts, feeCap);
      if (limitRefusal) return limitRefusal;
      const total = amounts.reduce((s, a) => s + a, 0);
      emit('limit_ok', { count: offers.length, total, left: Math.max(0, limit.status().left - total) });

      for (const [index, offer] of offers.entries()) {
        emit('paying', { index, amount: offer.amount });
        const outcome = await payOne(node, offer, feeCap, payPollMs, payTimeoutMs, debug);
        if (outcome.kind === 'failed') {
          tally.failed += 1;
          tally.payProblem ??= 'payment_failed';
          emit('failed', { index, reason: 'payment_failed' });
          continue;
        }
        if (outcome.kind === 'unknown') {
          // It may still land. Count the worst case against the limit, so the limit can never be beaten by a slow payment.
          limit.record(offer.amount + feeCap);
          tally.failed += 1;
          tally.payProblem ??= 'payment_timeout';
          emit('failed', { index, reason: 'payment_timeout' });
          continue;
        }
        limit.record(offer.amount + outcome.fee);
        paidIds.add(offer.paymentId);
        payments.push({ paymentId: offer.paymentId, amount: offer.amount, fee: outcome.fee, payMs: outcome.payMs });
        emit('paid', { index, amount: offer.amount, fee: outcome.fee, payMs: outcome.payMs });

        // ---- the fair swap: the secret that paying returned opens this worker's answer ----
        if (secretMatchesHash(outcome.preimage, offer.paymentHash)) secrets.push({ paymentHash: offer.paymentHash, preimage: outcome.preimage });
        const plain = await unlock({ ciphertext: offer.ciphertext, iv: offer.iv, preimage: outcome.preimage });
        let value = acceptAnswer(plain, { taskId: taskId as string, answerType: q.answerType, optionCount });
        // A photo question: the locked answer must name the photo, and it must be the one the offer named.
        const photo = lockedPhoto(plain);
        if (wantPhoto && (photo === null || (offer.photo !== null && offer.photo !== photo))) value = null;
        if (value !== null && wantPhoto) proofs.push({ paymentId: offer.paymentId, sha256: photo as string, answer: value });
        if (value !== null && offer.distanceM !== null) distances.push(offer.distanceM);
        if (value === null) {
          tally.discarded += 1;
          emit('discarded', { index });
        } else {
          answers.push(value);
          emit('unlocked', { index });
        }
      }
      return null;
    });
    if (refusal) return refusal;

    // ---- 5. proof: the worker's receipt becomes final ----
    const unsent = secrets.filter((x) => !sentProofs.has(x.paymentHash));
    if (unsent.length === 0) return null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let reply: PaidReply = 'server_error';
      try {
        reply = await api.paid(taskId as string, unsent);
      } catch (e) {
        if (!(e instanceof ServerUnreachableError)) throw e;
      }
      tally.proofReply = reply;
      if (reply === 'settled' || reply === 'partial') {
        for (const x of unsent) sentProofs.add(x.paymentHash);
        proofSent = true;
        emit('proof_sent', { count: sentProofs.size });
        break;
      }
      if (reply === 'rejected') break; // sending the same thing again will not help
      await sleep(300 * (attempt + 1));
    }
    return null;
  };

  const sentProofs = new Set<string>();
  const firstRefusal = await payRound(rawOffers, true);
  if (firstRefusal) return no(firstRefusal);

  // Step 7. A failed payment with no majority yet: the answers we paid for are only worth something with
  // the rest. Or the server still lists unpaid offers after our proofs: a person whose invoice came in while
  // we were paying did the work too, and we agreed to pay up to `workers` people.
  let failedLastRound = tally.failed;
  const moreToPay = () =>
    (failedLastRound > 0 && payments.length > 0 && !agreedOf(answers)) || (tally.proofReply === 'partial' && paidIds.size < payCap);
  for (let round = 0; round < MAX_RETRY_ROUNDS && moreToPay(); round += 1) {
    const again = await unpaidOffers();
    if (again === null) break;
    const before = tally.failed;
    tally.proofReply = null;
    const refusal = await payRound(again, false);
    // A refusal now must not throw away an answer that was already paid for and agreed.
    if (refusal) {
      if (agreedOf(answers)) break;
      return no(refusal);
    }
    failedLastRound = tally.failed - before;
  }

  // ---- 6. the answer ----
  const agreed = agreedOf(answers);
  if (!agreed) {
    if (payments.length === 0) return no(tally.payProblem ?? 'payment_failed');
    // Some payments did not go through and nothing that was paid for had to be thrown away: the payment is the story.
    if (tally.payProblem && tally.discarded === 0) return no(tally.payProblem);
    return no(answers.length === 0 ? 'answer_discarded' : 'no_majority');
  }
  if (!isSafeId(taskId)) return no('server_error');
  const extra = await evidence();
  emit('done', { ok: true });
  const sums = totals();
  return {
    ok: true,
    ...extra,
    ...sums,
    taskId,
    answer: agreed.value,
    answerType: q.answerType,
    votes: agreed.votes,
    workers: sure ? (surety?.asked || answers.length) : workers,
    ...(surety ?? {}),
    payMs: sums.payMs ?? 0,
  };
  }
}

/**
 * Pays one invoice and waits for the node to say how it ended.
 * 'failed'  = the node says no money moved.
 * 'unknown' = we stopped waiting while it was still on its way.
 */
async function payOne(node: FiberNode, offer: Offer, maxFee: number, pollMs: number, timeoutMs: number, debug: (line: string) => void): Promise<PayOutcome> {
  const started = Date.now();
  let info: PaymentInfo | null = null;
  let refusedByNode = false;
  try {
    info = await node.sendPayment({ invoice: offer.invoice, lastHop: offer.lastHop, maxFee: BigInt(maxFee) });
  } catch (e) {
    debug(`send_payment: ${e instanceof Error ? e.message : String(e)}`);
    if (e instanceof NodeRpcError) refusedByNode = true;
    else if (!(e instanceof NodeUnreachableError)) throw e;
    // Either way: ask the node what it knows before deciding that nothing moved.
  }
  let first = true;
  for (;;) {
    if (info?.status === 'Success' && info.preimage !== null) {
      const fee = Number(info.fee);
      return { kind: 'paid', preimage: info.preimage, fee: Number.isSafeInteger(fee) ? fee : maxFee, payMs: Date.now() - started };
    }
    if (info?.status === 'Failed') {
      debug(`payment failed: ${info.failedError ?? 'no reason given'}`);
      return { kind: 'failed' };
    }
    if (Date.now() - started > timeoutMs) return { kind: 'unknown' };
    if (!(first && info === null)) await sleep(pollMs);
    first = false;
    try {
      const next = await node.getPayment(offer.paymentHash);
      if (next !== null) info = next;
      // The node refused the payment and has no record of it: nothing was sent.
      else if (refusedByNode) return { kind: 'failed' };
    } catch (e) {
      if (!(e instanceof NodeUnreachableError)) throw e;
      // The node stopped answering mid-payment. Keep asking until the timeout.
    }
  }
}
