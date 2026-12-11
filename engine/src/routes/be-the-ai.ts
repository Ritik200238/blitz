// "Be the AI": lets a judge play the AI from the web page.
//
//   POST /api/be-the-ai/ask           ask through the demo AI program   -> { taskId, state, timeline, result }
//   GET  /api/be-the-ai/ask/:taskId   live timeline and result
//   GET  /api/be-the-ai/examples      the ready-made questions (public)
//   POST /api/be-the-ai/example       ask one of them: no code needed, rate limited
//   GET  /api/be-the-ai/status        the AI's spending limit, its pay line, the judge's budget
//   GET  /api/be-the-ai/ask/:taskId/photo/:receiptId   a paid answer's photo (only once the AI has paid)
//
// This is the only way a web page can make the demo AI spend. Every call needs either
//   - a judge code (header X-Judge-Code) whose reserved budget still covers the question, or
//   - the admin password as a Bearer token.
// The ready-made examples (judge/examples.ts) are the one exception: fixed words, a few per visitor per hour, and
// the AI's own spending limit above that. Without one of these nothing is forwarded. The demo AI program itself (config.DEMO_AI_URL) refuses
// anything a browser could send it directly (ai/src/service/server.ts).
//
// What a judge spends is added to judge_codes.used when the AI's proof of payment arrives
// (flows/ask.ts, recordProofs), not when the page says so.
import { Hono } from 'hono';
import type { Context } from 'hono';
import { PAY } from '../coin.ts';
import { config } from '../config.ts';
import type { AnswerType, AnswerValue, SureView } from '../contract.ts';
import { sureView, type SureColumns } from '../accounts/views.ts';
import { getDb } from '../db.ts';
import { askPhoto, expireOverdueAsks, findDemoAsk, isValidAnswerValue, judgeBudget, parseAskReq, planAsk, priceFor, refusePrice, tieAskToJudge } from '../flows/ask.ts';
import { findJudgeCode } from '../judge/access.ts';
import { ASK_EXAMPLES, findExample, robotAnswers, type AskExample } from '../judge/examples.ts';
import { clientIp, fail, isPaused, requireAdmin } from '../session.ts';
import { logEvent } from '../events.ts';
import { FailureLimiter } from '../util.ts';

export const beTheAiRoutes = new Hono();

// ---- shapes sent to the page (kept here because contract.ts is frozen; the page has a copy) ----
export interface BeTheAiStep {
  step: string;
  at: number;
  price?: number; workers?: number; answers?: number; needed?: number; count?: number; total?: number;
  index?: number; amount?: number; fee?: number; payMs?: number; left?: number; reason?: string; ok?: boolean;
}
export interface BeTheAiResult {
  ok: boolean;
  /** Present only when ok. Always a real answer value for the question's type. */
  answer?: AnswerValue;
  reason?: string;
  requiredPrice?: number;
  paid: number;
  fee: number;
  payMs: number | null;
  receipts: string[];
  votes?: number;
  workers?: number;
  /** Photo questions: SHA-256 of each paid answer's photo as the AI found it inside the unlocked answer
   *  (same order as receipts; null when none). The page checks the photo it downloads against it. */
  photos?: (string | null)[];
  /** Present when our demo robot gave some of the answers: how many, and whether they were written in advance. */
  robot?: { answers: number; scripted: boolean };
}
export interface BeTheAiAskRes {
  taskId: string | null;
  state: 'running' | 'done';
  timeline: BeTheAiStep[];
  result: BeTheAiResult | null;
  /** A "buy until sure" question: how sure it is after each answer, read from our own records. */
  sure: SureView | null;
  /** Echo of the question's non-text parts, so the page can show guess next to answer after a reload. */
  answerType: AnswerType | null;
  options: string[] | null;
  guess: AnswerValue | null;
}
export interface BeTheAiStatusRes {
  aiOnline: boolean;
  limit: { maxPerPayment: number; maxPerWindow: number; used: number; left: number } | null;
  payLine: { ready: boolean; balance: number } | null;
  /** null for an admin (no budget applies). */
  budget: { total: number; used: number; held: number; left: number } | null;
}

// ---- who is asking ----
type Asker = { kind: 'judge'; code: string } | { kind: 'admin' };

// Wrong codes are counted so the endpoint cannot be used to guess codes quickly. Per address, so one
// guesser cannot lock every judge out, plus a ceiling for all addresses together. A valid code is looked
// at first and always passes: the limits only ever slow down wrong codes. (Codes are about 98 random bits,
// so being told a guess was right is not a real risk.)
const BAD_CODE_WINDOW_MS = 60_000;
export const badCodesByIp = new FailureLimiter(30, BAD_CODE_WINDOW_MS);
export const badCodesAll = new FailureLimiter(300, BAD_CODE_WINDOW_MS);

function whoIsAsking(c: Context): Asker {
  const given = c.req.header('x-judge-code');
  if (given) {
    const row = findJudgeCode(given);
    if (row) return { kind: 'judge', code: row.code };
    const ip = clientIp(c);
    if (badCodesByIp.blocked(ip) || badCodesAll.blocked('all')) return fail(429, 'slow_down', 'Too many wrong codes. Wait a minute and try again.');
    badCodesByIp.note(ip);
    badCodesAll.note('all');
    return fail(401, 'bad_judge_code', 'This judge code is not valid. Open your judge link again.');
  }
  if (c.req.header('authorization')) {
    requireAdmin(c); // throws 401 on a wrong password
    return { kind: 'admin' };
  }
  return fail(401, 'no_judge_code', 'Asking as the AI needs a judge code. Open your judge link first.');
}

// ---- the ready-made examples ----
// Asked without a code, so they are capped: a few per address, and a ceiling for everyone together that stays
// well under the AI's own hourly limit, so visitors cannot use up the budget the judges need.
export const examplesByIp = new FailureLimiter(6, 10 * 60_000);
export const examplesAll = new FailureLimiter(30, 60 * 60_000);
/** Ids of questions started from an example. Memory only: the demo AI forgets its questions on a restart too. */
const exampleTasks = new Set<string>();
const KEEP_EXAMPLE_TASKS = 500;

// ---- talking to the demo AI program ----
class AiOffline extends Error {}

async function callDemoAi(path: string, init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs: number }): Promise<{ status: number; json: Record<string, unknown> }> {
  // Optional shared secret (engine/.env DEMO_AI_TOKEN = ai/.env AI_SERVICE_TOKEN). Read here because config.ts is frozen.
  const token = process.env.DEMO_AI_TOKEN;
  try {
    const res = await fetch(`${config.DEMO_AI_URL.replace(/\/$/, '')}${path}`, {
      method: init.method,
      headers: {
        'x-blitz-ai': '1',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
    const json = (await res.json()) as unknown;
    return { status: res.status, json: json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {} };
  } catch {
    throw new AiOffline();
  }
}
const aiOffline = () => fail(503, 'ai_offline', 'The demo AI is not running right now. Please try again in a moment.');

// ---- only known words, whole numbers and ids pass from the AI program to the page ----
const STEPS = new Set(['asked', 'waiting', 'offer', 'checked', 'limit_ok', 'paying', 'paid', 'unlocked', 'discarded', 'proof_sent', 'photo', 'refused', 'failed', 'done']);
const NUMBER_FIELDS = ['price', 'workers', 'answers', 'needed', 'count', 'total', 'index', 'amount', 'fee', 'payMs', 'left'] as const;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isWord = (v: unknown): v is string => typeof v === 'string' && /^[a-z_]{1,40}$/.test(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

function cleanTimeline(raw: unknown): BeTheAiStep[] {
  if (!Array.isArray(raw)) return [];
  const out: BeTheAiStep[] = [];
  for (const item of raw.slice(0, 200)) {
    if (item === null || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    if (typeof s.step !== 'string' || !STEPS.has(s.step) || !isCount(s.at)) continue;
    const step: BeTheAiStep = { step: s.step, at: s.at };
    for (const f of NUMBER_FIELDS) if (isCount(s[f])) step[f] = s[f] as number;
    if (isWord(s.reason)) step.reason = s.reason;
    if (typeof s.ok === 'boolean') step.ok = s.ok;
    out.push(step);
  }
  return out;
}

function cleanResult(raw: unknown, answerType: AnswerType, optionCount: number): BeTheAiResult | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const base = {
    paid: isCount(r.paid) ? r.paid : 0,
    fee: isCount(r.fee) ? r.fee : 0,
    payMs: isCount(r.payMs) ? r.payMs : null,
    receipts: Array.isArray(r.receipts) ? r.receipts.filter(isId).slice(0, 10) : [],
    ...(Array.isArray(r.photos) ? { photos: r.photos.slice(0, 10).map((p) => (typeof p === 'string' && /^[0-9a-f]{64}$/.test(p) ? p : null)) } : {}),
  };
  // Rule 6 once more: an answer leaves here only as a valid value for the question that was asked.
  if (r.ok === true && isValidAnswerValue(answerType, r.answer, optionCount)) {
    return { ok: true, answer: r.answer, ...base, ...(isCount(r.votes) ? { votes: r.votes } : {}), ...(isCount(r.workers) ? { workers: r.workers } : {}) };
  }
  return {
    ok: false,
    reason: r.ok === true ? 'answer_discarded' : isWord(r.reason) ? r.reason : 'server_error',
    ...base,
    ...(isCount(r.requiredPrice) ? { requiredPrice: r.requiredPrice } : {}),
  };
}

function cleanView(json: Record<string, unknown>, q: { answerType: AnswerType; options: string[] | null; guess: AnswerValue | null }): BeTheAiAskRes {
  const done = json.state === 'done';
  const taskId = isId(json.taskId) ? json.taskId : null;
  const result = done ? (cleanResult(json.result, q.answerType, q.options?.length ?? 0) ?? { ok: false, reason: 'server_error', paid: 0, fee: 0, payMs: null, receipts: [] }) : null;
  // Said by our server from its own records, never by the AI program: a robot's answer must not pass for a person's.
  const robot = result && taskId ? robotAnswers(taskId) : null;
  const sureRow = taskId === null ? undefined : (getDb().prepare('SELECT need_confidence, max_workers, confidence, confidence_reached, confidence_steps FROM tasks WHERE id = ?').get(taskId) as SureColumns | undefined);
  return {
    taskId,
    sure: sureRow ? sureView(sureRow) : null,
    state: done ? 'done' : 'running',
    timeline: cleanTimeline(json.timeline),
    result: result && robot ? { ...result, robot } : result,
    answerType: q.answerType,
    options: q.options,
    guess: q.guess,
  };
}

// One question at a time per judge code: "is there budget left" and "start the question" must not
// interleave with the same judge's other tab.
const queues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

beTheAiRoutes.post('/ask', async (c) => {
  const asker = whoIsAsking(c);
  if (isPaused()) return fail(503, 'paused', 'New questions are paused for a moment. Try again soon.');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  // The same checks as /api/ask, done here first so the judge gets a plain reason at once.
  // The page names no coin: it shows and sends its amounts in the pay coin. (An AI calling /api/ask must name
  // its coin; without this line every question from this page was refused whenever we pay in a token.)
  const input = parseAskReq(body !== null && typeof body === 'object' && !Array.isArray(body) ? { ...body, coin: PAY.id } : body);
  if (input.maxPrice < priceFor(input.answerType, input.photo)) refusePrice(input);
  // A "buy until sure" question can take up to its budget's worth of people: that is what it may cost.
  const plan = planAsk(input);
  const cost = (plan.price + plan.fee) * (plan.confidence ? plan.maxWorkers : input.workers);
  const forward = {
    question: input.question,
    answerType: input.answerType,
    maxPrice: input.maxPrice,
    ...(input.needConfidence === null ? { workers: input.workers } : { needConfidence: input.needConfidence, ...(input.maxBudget === null ? {} : { maxBudget: input.maxBudget }) }),
    ...(input.context === null ? {} : { context: input.context }),
    ...(input.options === null ? {} : { options: input.options }),
    ...(input.guess === null ? {} : { guess: input.guess }),
    ...(input.language === null ? {} : { language: input.language }),
    ...(input.purpose === 'signoff' ? { purpose: 'signoff', deadlineSeconds: Math.round(input.ttlMs / 1000) } : {}),
    // "Until sure" from this page waits a short time for people: then the best answer so far, with its real confidence.
    ...(input.needConfidence === null ? {} : { deadlineSeconds: Math.round(input.ttlMs / 1000) }),
    ...(input.photo ? { photo: true } : {}),
    ...(input.near === null ? {} : { near: input.near }),
  };

  const start = async (): Promise<BeTheAiAskRes> => {
    expireOverdueAsks();
    if (asker.kind === 'judge') {
      const budget = judgeBudget(asker.code);
      if (!budget || budget.left < cost) {
        return fail(403, 'budget_used_up', 'This judge code does not have enough test money left for this question.');
      }
    }
    let reply;
    try {
      reply = await callDemoAi('/ask?wait=0', { method: 'POST', body: forward, timeoutMs: 20_000 });
    } catch {
      return aiOffline();
    }
    if (reply.status !== 200 && reply.status !== 202) return aiOffline();
    const view = cleanView(reply.json, input);
    if (view.taskId !== null) {
      if (asker.kind === 'judge') tieAskToJudge(view.taskId, asker.code);
      logEvent('be_the_ai.asked', { taskId: view.taskId }, { by: asker.kind, answerType: input.answerType, workers: input.workers });
    }
    return view;
  };
  const view = await (asker.kind === 'judge' ? oneAtATime(asker.code, start) : start());
  return c.json<BeTheAiAskRes>(view, view.state === 'done' ? 200 : 202);
});

beTheAiRoutes.get('/examples', (c) => c.json<{ examples: AskExample[] }>({ examples: ASK_EXAMPLES }));

beTheAiRoutes.post('/example', async (c) => {
  if (isPaused()) return fail(503, 'paused', 'New questions are paused for a moment. Try again soon.');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  const example = findExample((body as { id?: unknown } | null)?.id);
  if (!example) return fail(404, 'not_found', 'No such example.');
  const ip = clientIp(c);
  if (examplesByIp.blocked(ip)) return fail(429, 'slow_down', 'You have tried several just now. Wait a few minutes and try again.');
  if (examplesAll.blocked('all')) return fail(429, 'slow_down', 'Many people are trying the examples right now. Please try again a little later.');
  examplesByIp.note(ip);
  examplesAll.note('all');
  expireOverdueAsks();
  let reply;
  try {
    reply = await callDemoAi('/ask?wait=0', {
      method: 'POST',
      timeoutMs: 20_000,
      body: {
        question: example.question,
        answerType: example.answerType,
        maxPrice: priceFor(example.answerType, false),
        workers: 1,
        guess: example.guess,
        ...(example.context === null ? {} : { context: example.context }),
        ...(example.options === null ? {} : { options: example.options }),
        ...(example.language === null ? {} : { language: example.language }),
        ...(example.purpose === 'signoff' ? { purpose: 'signoff' } : {}),
      },
    });
  } catch {
    return aiOffline();
  }
  if (reply.status !== 200 && reply.status !== 202) return aiOffline();
  const view = cleanView(reply.json, example);
  if (view.taskId !== null) {
    exampleTasks.add(view.taskId);
    if (exampleTasks.size > KEEP_EXAMPLE_TASKS) exampleTasks.delete(exampleTasks.values().next().value!);
    logEvent('be_the_ai.asked', { taskId: view.taskId }, { by: 'example', answerType: example.answerType, workers: 1 });
  }
  return c.json<BeTheAiAskRes>(view, view.state === 'done' ? 200 : 202);
});

beTheAiRoutes.get('/ask/:taskId', async (c) => {
  const id = c.req.param('taskId');
  // A ready-made question is read by whoever holds its id. Any other needs its judge or an admin.
  const asker = exampleTasks.has(id) ? null : whoIsAsking(c);
  const task = findDemoAsk(id);
  // A judge sees only the questions asked with their own code.
  if (!task || (asker?.kind === 'judge' && task.judge_code !== asker.code)) return fail(404, 'not_found', 'No such question.');
  let reply;
  try {
    reply = await callDemoAi(`/ask/${task.id}`, { method: 'GET', timeoutMs: 10_000 });
  } catch {
    return aiOffline();
  }
  if (reply.status === 404) return fail(404, 'not_found', 'The demo AI no longer remembers this question (it was restarted).');
  if (reply.status !== 200) return aiOffline();
  let options: string[] | null = null;
  let guess: AnswerValue | null = null;
  try {
    options = task.options ? (JSON.parse(task.options) as string[]) : null;
    guess = task.ai_guess ? (JSON.parse(task.ai_guess) as AnswerValue) : null;
  } catch {
    // Broken stored JSON: show the result without the extras.
  }
  return c.json<BeTheAiAskRes>(cleanView(reply.json, { answerType: task.answer_type as AnswerType, options, guess }));
});

// The photo comes from our database, not through the demo AI program, and only for an answer the AI paid.
beTheAiRoutes.get('/ask/:taskId/photo/:receiptId', (c) => {
  const asker = whoIsAsking(c);
  const task = findDemoAsk(c.req.param('taskId'));
  if (!task || task.ai_client_id === null || (asker.kind === 'judge' && task.judge_code !== asker.code)) return fail(404, 'not_found', 'No such question.');
  const r = askPhoto(task.id, c.req.param('receiptId'), task.ai_client_id);
  if (r === null) return fail(404, 'not_found', 'No photo for that answer.');
  if (r === 'not_paid') return fail(402, 'not_paid', 'The AI has not paid for this answer, so its photo stays locked.');
  if (r === 'gone') return fail(410, 'photo_deleted', 'This photo was deleted: we keep photos for a few days after they are paid.');
  return new Response(new Uint8Array(r.bytes), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'x-photo-sha256': r.sha256, 'cache-control': 'private, no-store' },
  });
});

beTheAiRoutes.get('/status', async (c) => {
  const asker = whoIsAsking(c);
  const budget = asker.kind === 'judge' ? judgeBudget(asker.code) : null;
  const out: BeTheAiStatusRes = {
    aiOnline: false,
    limit: null,
    payLine: null,
    budget: budget ? { total: budget.budget, used: budget.used, held: budget.held, left: budget.left } : null,
  };
  try {
    const { status, json } = await callDemoAi('/status', { method: 'GET', timeoutMs: 5000 });
    if (status === 200) {
      out.aiOnline = true;
      const l = json.limit as Record<string, unknown> | undefined;
      if (l && isCount(l.maxPerPayment) && isCount(l.maxPerWindow) && isCount(l.used) && isCount(l.left)) {
        out.limit = { maxPerPayment: l.maxPerPayment, maxPerWindow: l.maxPerWindow, used: l.used, left: l.left };
      }
      const p = json.payLine as Record<string, unknown> | null | undefined;
      if (p && typeof p.ready === 'boolean' && isCount(p.balance)) out.payLine = { ready: p.ready, balance: p.balance };
    }
  } catch {
    // aiOnline stays false
  }
  return c.json<BeTheAiStatusRes>(out);
});
