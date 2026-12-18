// "Ask a human": everything the AI side does to the database.
// The HTTP routes (routes/ask.ts, routes/be-the-ai.ts) only parse requests and call into here.
//
// This part never calls another part of the engine. It writes `tasks` rows (kind 'ai') and reads the
// `answers` and `payments` rows the accounts and money parts write for them (docs/ARCHITECTURE.md,
// "The database is the meeting point"). The only payments it changes are payer = 'ai' rows: to record a
// proof the AI sent, and to hand our server the pay of an answer the AI no longer waits for.
import { noteBalance, rearmBalance } from './low-balance.ts';
import { requireAllowed } from './screen.ts';
import { memberIds } from '../accounts/group.ts';
import { requireOwnImages } from './images.ts';
import { isCountry } from '../accounts/profile.ts';
import { requireWithinLimits } from './limits.ts';
import { PAY, payLineMost } from '../coin.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTPException } from 'hono/http-exception';
import {
  apiError,
  ASK_POOLS,
  ANSWER_FORMATS,
  type AnswerFormat,
  CONFIDENCE_RULES,
  POOL_RULES,
  type AskPool,
  LANGUAGE_CODES,
  NEAR_RULES,
  PANEL_RULES,
  mostPaidFor,
  SIGNOFF_DEADLINE,
  UNITS_PER_COIN,
  WORK_RULES,
  type AnswerType,
  type AskPurpose,
  type LanguageCode,
  type AnswerValue,
  type AskPreviewRes,
  type AskRes,
  type AskStatusRes,
  type LastHop,
  type NearPlace,
  type Offer,
  type JobSpec,
  hourlyLeast,
} from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { proofMatches } from '../fiber/swap.ts';
import { findJudgeCode } from '../judge/access.ts';
import { fail } from '../session.ts';
import { forwardFee, newId, newToken, normHash, sha256Hex } from '../util.ts';
import { afterPaid } from './after-paid.ts';
import { screenOutWaitingAnswers, settleConfidenceAtDeadline } from '../accounts/tasks.ts';
import { kindOfTask, usualSkill } from '../accounts/skills.ts';
import { bestCaseMore, classCount } from '../checks/confidence.ts';
import { feeFor } from './fee.ts';
import { maxWorkersFor } from '../checks/agreement.ts';
import { isBlockedBy, workersForHandles } from '../accounts/people.ts';
import { finishIfDone, requireTextTasks } from './work.ts';
import { inFront } from '../accounts/presence.ts';
import { askEstimate } from './estimate.ts';
import { feesPaid, grantBalance, isPrepaid, prepaidAnswers, questionHold, requireBalanceFor, setPrepaid } from './prepaid.ts';
import { basePay, claimMsOf, mostCostPerPerson, mostPerPerson, parseJobSpec } from '../accounts/job-spec.ts';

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
const ASK_FIELDS = new Set(['panel', 'stopWhenClear', 'optionLinks', 'askReason', 'question', 'context', 'answerType', 'options', 'maxPrice', 'workers', 'guess', 'coin', 'language', 'purpose', 'deadlineSeconds', 'photo', 'near', 'needConfidence', 'maxBudget', 'idempotencyKey', 'dryRun', 'only', 'applyFirst', 'job', 'pool', 'crowdAfterSeconds', 'public', 'format', 'image', 'optionImages', 'glance', 'country']);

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
  /** 1 when asked by a prepaid key (flows/prepaid.ts). */
  prepaid: number;
  language: string | null;
  purpose: string;
  photo: number;
  /** "Buy until sure" (checks/confidence.ts): null on every other question. */
  need_confidence: number | null;
  max_workers: number | null;
  confidence: number | null;
  confidence_reached: number | null;
  asked: number | null;
  /** Our fee per paid answer, in units. */
  fee: number;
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
  task_id: string;
  payer: string;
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
  /** From the answer: its photo's SHA-256 and the rounded distance from the place. */
  photo: string | null;
  distance_m: number | null;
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
  /** 1 or 3; a written task: 1 to WORK_RULES.maxSeats places. */
  workers: number;
  guess: AnswerValue | null;
  language: LanguageCode | null;
  purpose: AskPurpose;
  /** How long people have to answer: the usual 30 minutes, or a sign-off's deadline. */
  ttlMs: number;
  /** The AI sent deadlineSeconds itself (else a default applies; see createAsk for free test keys). */
  deadlineSet: boolean;
  photo: boolean;
  near: NearPlace | null;
  /** "Buy until sure": how sure the answer must be; null for a plain 1- or 3-person question. */
  needConfidence: number | null;
  /** With needConfidence: the most the whole question may cost, fee included. null: maxPrice for the most people we ask. */
  maxBudget: number | null;
  idempotencyKey: string | null;
  dryRun: boolean;
  /** Ask only these people (handles from GET /api/people). null: anyone who fits. */
  only: string[] | null;
  /** Written work: people apply first and the AI picks who writes. */
  applyFirst: boolean;
  /** Written work with more to it (accounts/job-spec.ts). null: plain written work, or not written work. */
  job: JobSpec | null;
  /** A panel vote: a link per option (null when no option has one), and whether people add a reason. */
  optionLinks: (string | null)[] | null;
  askReason: boolean;
  /** A panel vote: every vote is paid; it may stop once the winner cannot change. */
  panel: boolean;
  stopWhenClear: boolean;
  format: AnswerFormat | null;
  image: string | null;
  optionImages: (string | null)[] | null;
  glance: boolean;
  country: string | null;
  /** Who may answer; null: left out (createAsk decides). */
  pool: AskPool | null;
  /** mine_then_crowd: seconds before everyone may answer. */
  crowdAfterSeconds: number | null;
  /** Whether the public receipt shows the question and answer; null: left out. */
  isPublic: boolean | null;
}

/**
 * A link a person opens to judge one option of a panel vote: https to a named host only, so it cannot point at
 * the person's own router or computer, carry a password, or open something that is not a web page.
 */
export function panelLink(raw: unknown, i: number): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const bad = (why: string): never => fail(400, 'bad_option_links', `optionLinks[${i}]: ${why}`);
  if (typeof raw !== 'string') return bad('must be a link or null.');
  const t = raw.trim();
  if (chars(t) > PANEL_RULES.linkMaxChars) return bad(`at most ${PANEL_RULES.linkMaxChars} characters.`);
  if (UNSAFE_CHARS.test(t) || /\s/.test(t)) return bad('has characters a link cannot have.');
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return bad('is not a link.');
  }
  if (u.protocol !== 'https:') return bad('must start with https://.');
  if (u.username || u.password) return bad('cannot carry a name or password.');
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.') || /\.(local|localhost|internal|lan|home|test|invalid)$/.test(host) || host === 'localhost') {
    return bad('must go to a named public website, not an address or a local name.');
  }
  return u.toString();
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

  const isText = b.answerType === 'text';
  if (isText) requireTextTasks();
  else if (typeof b.answerType !== 'string' || !ANSWER_TYPES.includes(b.answerType as AnswerType)) {
    fail(400, 'bad_answer_type', 'answerType must be yes_no, choice or number.');
  }
  const answerType = b.answerType as AnswerType;

  if (b.format !== undefined && !(ANSWER_FORMATS.includes(b.format as AnswerFormat) && answerType === 'number' && b.panel === true)) {
    fail(400, 'bad_format', `format is ${ANSWER_FORMATS.join(', ')}, with answerType number and panel: true.`);
  }
  const format = (b.format as AnswerFormat | undefined) ?? null;
  const ordered = format === 'multi' || format === 'rank';
  let options: string[] | null = null;
  if (answerType === 'choice' || ordered) {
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
    fail(400, 'bad_options', 'Only a choice question, or a multi or rank panel, can have options.');
  }

  if (typeof b.maxPrice !== 'number' || !Number.isSafeInteger(b.maxPrice) || b.maxPrice <= 0) {
    fail(400, 'bad_max_price', 'maxPrice must be a whole number of units above 0 (1 coin = 100,000,000).');
  }
  // Prices are in the pay coin. An AI that pays in another one would offer a number that means something else.
  const coin = b.coin === undefined ? 'ckb' : b.coin;
  if (coin !== PAY.id) {
    throw new HTTPException(422, {
      res: Response.json({ ...apiError(422, 'wrong_coin', `Blitz pays workers in ${PAY.symbol} right now; this AI pays in ${String(coin)}.`), coin: PAY.id }, { status: 422 }),
    });
  }
  const maxPrice = b.maxPrice as number;

  let workers: number;
  if (isText) {
    // Written work: each place is one person writing once (RentAHuman's "spots").
    if (b.workers !== undefined && (typeof b.workers !== 'number' || !Number.isSafeInteger(b.workers) || b.workers < 1 || b.workers > WORK_RULES.maxSeats)) {
      fail(400, 'bad_workers', `A written task takes 1 to ${WORK_RULES.maxSeats} people.`);
    }
    workers = (b.workers as number | undefined) ?? 1;
    if (b.guess !== undefined) fail(400, 'bad_guess', 'A written task takes no guess.');
  } else if (b.panel === true) {
    // A panel vote: as many people as the AI wants opinions from, each paid.
    // People you chose (your team, or one person) may be a vote of one; strangers are asked at least two.
    const chosen = b.only !== undefined || b.pool === 'mine';
    const { max } = PANEL_RULES.people;
    const min = chosen ? 1 : PANEL_RULES.people.min;
    if (b.workers !== undefined && (typeof b.workers !== 'number' || !Number.isSafeInteger(b.workers) || b.workers < min || b.workers > max)) {
      fail(400, 'bad_workers', `A panel vote takes ${min} to ${max} people.`);
    }
    workers = (b.workers as number | undefined) ?? PANEL_RULES.people.default;
  } else {
    if (b.workers !== undefined && b.workers !== 1 && b.workers !== 3) fail(400, 'bad_workers', 'workers must be 1 or 3.');
    workers = b.workers === 3 ? 3 : 1;
  }
  if (b.applyFirst !== undefined && (typeof b.applyFirst !== 'boolean' || (b.applyFirst && !isText))) {
    fail(400, 'bad_apply_first', 'applyFirst is true or false, and only for a written task (answerType text).');
  }
  const applyFirst = b.applyFirst === true;
  // only already names who may take it; with applications anyone could apply around it.
  if (applyFirst && b.only !== undefined) fail(400, 'bad_apply_first', 'applyFirst and only do not go together: only already picks the people.');

  let guess: AnswerValue | null = null;
  if (b.guess !== undefined) {
    if (!isValidAnswerValue(answerType, b.guess, options?.length ?? 0)) {
      fail(400, 'bad_guess', 'guess must be a possible answer: true/false, an option number, or a number.');
    }
    guess = b.guess as AnswerValue;
  }

  let language: LanguageCode | null = null;
  if (b.language !== undefined) {
    if (typeof b.language !== 'string' || !LANGUAGE_CODES.includes(b.language as LanguageCode)) {
      fail(400, 'bad_language', `language must be one of: ${LANGUAGE_CODES.join(', ')}.`);
    }
    language = b.language as LanguageCode;
  }

  if (b.purpose !== undefined && b.purpose !== 'question' && b.purpose !== 'signoff') fail(400, 'bad_purpose', 'purpose must be question or signoff.');
  const purpose: AskPurpose = b.purpose === 'signoff' ? 'signoff' : 'question';
  let ttlMs: number = ASK_LIMITS.ttlMs;
  if (purpose === 'signoff') {
    // A sign-off is "OK to do this?": approve (true) or reject (false), nothing else.
    if (answerType !== 'yes_no') fail(400, 'bad_purpose', 'A sign-off is answered approve or reject: use answerType yes_no.');
    const d = b.deadlineSeconds === undefined ? SIGNOFF_DEADLINE.defaultSeconds : b.deadlineSeconds;
    if (typeof d !== 'number' || !Number.isSafeInteger(d) || d < SIGNOFF_DEADLINE.minSeconds || d > SIGNOFF_DEADLINE.maxSeconds) {
      fail(400, 'bad_deadline', `deadlineSeconds must be a whole number from ${SIGNOFF_DEADLINE.minSeconds} to ${SIGNOFF_DEADLINE.maxSeconds}.`);
    }
    ttlMs = (d as number) * 1000;
  } else if (isText) {
    // Written work can run for days; a day unless the AI says otherwise.
    const d = b.deadlineSeconds === undefined ? 24 * 3600 : b.deadlineSeconds;
    if (typeof d !== 'number' || !Number.isSafeInteger(d) || d < 600 || d > 7 * 24 * 3600) {
      fail(400, 'bad_deadline', 'deadlineSeconds for a written task must be a whole number from 600 (10 minutes) to 604800 (7 days).');
    }
    ttlMs = (d as number) * 1000;
  } else if (b.deadlineSeconds !== undefined) {
    // "Buy until sure" and a panel vote may say how long they wait for people (checked below, once needConfidence is read).
    if (b.needConfidence === undefined && b.panel !== true) fail(400, 'bad_deadline', 'Only a sign-off, a "buy until sure" question, a panel vote or a written task has deadlineSeconds.');
    const d = b.deadlineSeconds;
    if (typeof d !== 'number' || !Number.isSafeInteger(d) || d < SIGNOFF_DEADLINE.minSeconds || d > ASK_LIMITS.ttlMs / 1000) {
      fail(400, 'bad_deadline', `deadlineSeconds for a "buy until sure" question or a panel vote must be a whole number from ${SIGNOFF_DEADLINE.minSeconds} to ${ASK_LIMITS.ttlMs / 1000}. When it runs out, the answers so far are the answer.`);
    }
    ttlMs = (d as number) * 1000;
  }

  if (b.photo !== undefined && typeof b.photo !== 'boolean') fail(400, 'bad_photo', 'photo must be true or false.');
  const photo = b.photo === true;
  if (photo && purpose === 'signoff') fail(400, 'bad_photo', 'A sign-off is approve or reject; it takes no photo.');

  let near: NearPlace | null = null;
  if (b.near !== undefined) {
    const n = b.near as Record<string, unknown> | null;
    if (n === null || typeof n !== 'object' || Array.isArray(n)) fail(400, 'bad_near', 'near must be { lat, lng, radiusM }.');
    for (const key of Object.keys(n!)) if (!['lat', 'lng', 'radiusM'].includes(key)) fail(400, 'bad_near', `Unknown field "near.${key.slice(0, 40)}".`);
    const { lat, lng, radiusM } = n!;
    if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) fail(400, 'bad_near', 'near.lat must be -90 to 90.');
    if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) fail(400, 'bad_near', 'near.lng must be -180 to 180.');
    if (typeof radiusM !== 'number' || !Number.isSafeInteger(radiusM) || radiusM < NEAR_RULES.minRadiusM || radiusM > NEAR_RULES.maxRadiusM) {
      fail(400, 'bad_near', `near.radiusM must be a whole number of metres from ${NEAR_RULES.minRadiusM} to ${NEAR_RULES.maxRadiusM}.`);
    }
    near = { lat: lat as number, lng: lng as number, radiusM: radiusM as number };
  }

  let needConfidence: number | null = null;
  if (b.needConfidence !== undefined) {
    const n = b.needConfidence;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < CONFIDENCE_RULES.min || n > CONFIDENCE_RULES.max) {
      fail(400, 'bad_confidence', `needConfidence must be a number from ${CONFIDENCE_RULES.min} to ${CONFIDENCE_RULES.max} (0.9 means 90% sure).`);
    }
    if (b.workers !== undefined) fail(400, 'bad_confidence', 'Send needConfidence or workers, not both: with needConfidence we ask as many people as it takes.');
    if (purpose === 'signoff') fail(400, 'bad_confidence', 'A sign-off is one person approving: it takes no needConfidence. Use workers: 3 for three people.');
    if (isText) fail(400, 'bad_confidence', 'Written work is reviewed by you, piece by piece: it takes no needConfidence. Use workers for the number of people.');
    needConfidence = n as number;
  }
  let maxBudget: number | null = null;
  if (b.maxBudget !== undefined) {
    if (needConfidence === null) fail(400, 'bad_budget', 'maxBudget goes with needConfidence. A plain question costs maxPrice per person at most.');
    if (typeof b.maxBudget !== 'number' || !Number.isSafeInteger(b.maxBudget) || b.maxBudget <= 0) fail(400, 'bad_budget', 'maxBudget must be a whole number of units above 0.');
    maxBudget = b.maxBudget as number;
  }
  let idempotencyKey: string | null = null;
  if (b.idempotencyKey !== undefined) {
    if (typeof b.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(b.idempotencyKey)) {
      fail(400, 'bad_idempotency_key', 'idempotencyKey must be 8 to 80 letters, digits, - or _.');
    }
    idempotencyKey = b.idempotencyKey as string;
  }
  if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') fail(400, 'bad_dry_run', 'dryRun must be true or false.');
  let only: string[] | null = null;
  if (b.only !== undefined) {
    const list = b.only;
    if (!Array.isArray(list) || list.length < 1 || list.length > CONFIDENCE_RULES.maxWorkers || !list.every((h) => typeof h === 'string' && /^p_[A-Za-z0-9]{6,20}$/.test(h))) {
      fail(400, 'bad_only', `only must be a list of 1 to ${CONFIDENCE_RULES.maxWorkers} person ids from GET /api/people.`);
    }
    only = [...new Set(list as string[])];
    if (workers > only.length) fail(400, 'bad_only', `workers: ${workers} needs at least ${workers} people in only.`);
  }

  // A job: written work with application questions, proof rules, pay by the hour, bonuses and the rest.
  let job: JobSpec | null = null;
  let jobApply = applyFirst;
  let jobPhoto = photo;
  if (b.job !== undefined) {
    if (!isText) fail(400, 'bad_job', 'job is for written work (answerType text).');
    if (typeof maxPrice === 'number' && Number.isSafeInteger(maxPrice) && maxPrice > 0) {
      job = parseJobSpec(b.job, { price: maxPrice, payMost: payLineMost(), near: near !== null, applyFirst, only: only !== null });
      // Application questions mean people apply first.
      if (job.applyQuestions) jobApply = true;
      // photo: true on a job is one photo as proof, said the job's way.
      if (photo && !job.proof?.photos) job.proof = { ...(job.proof ?? {}), photos: { min: 1, max: 1 } };
      // A job that needs photos to be sent, or check-ins at a place, is a photo task: the photo price and trust level apply.
      jobPhoto = (job.proof?.photos?.min ?? 0) > 0 || (job.pay?.type === 'hourly' && near !== null) || photo;
    }
  }

  // A panel vote: links for its options, and reasons.
  let optionLinks: (string | null)[] | null = null;
  if (b.optionLinks !== undefined) {
    if (answerType !== 'choice' || !options) fail(400, 'bad_option_links', 'optionLinks are for a choice question.');
    if (!Array.isArray(b.optionLinks) || b.optionLinks.length !== options!.length) fail(400, 'bad_option_links', 'Send one entry per option in optionLinks (null for an option with no link).');
    const links = (b.optionLinks as unknown[]).map((l, i) => panelLink(l, i));
    if (links.some((l) => l !== null)) optionLinks = links;
  }
  if (b.askReason !== undefined && (typeof b.askReason !== 'boolean' || (b.askReason && answerType !== 'choice' && format === null))) {
    fail(400, 'bad_ask_reason', 'askReason is true or false, and only for a choice question.');
  }
  const askReason = b.askReason === true;
  if (b.panel !== undefined && (typeof b.panel !== 'boolean' || (b.panel && answerType !== 'choice' && format === null))) fail(400, 'bad_panel', 'panel is true or false, and only for a choice question or an opinion format.');
  const panel = b.panel === true;
  if (panel && needConfidence !== null) fail(400, 'bad_panel', 'A panel vote has no right answer, so it cannot be "sure": use stopWhenClear instead of needConfidence.');
  if (panel && b.guess !== undefined) fail(400, 'bad_panel', 'A panel vote takes no guess: there is no right answer.');
  if (b.stopWhenClear !== undefined && (typeof b.stopWhenClear !== 'boolean' || (b.stopWhenClear && (!panel || format !== null)))) fail(400, 'bad_panel', 'stopWhenClear is true or false, and only with a choice panel.');
  const stopWhenClear = b.stopWhenClear === true;

  if (b.pool !== undefined && !ASK_POOLS.includes(b.pool as AskPool)) fail(400, 'bad_pool', `pool must be ${ASK_POOLS.join(', ')}.`);
  const pool = (b.pool as AskPool | undefined) ?? null;
  if (pool !== null && pool !== 'crowd' && only !== null) fail(400, 'bad_pool', 'only already names the people: leave pool out, or use one of the two.');
  let crowdAfterSeconds: number | null = null;
  if (b.crowdAfterSeconds !== undefined) {
    const { min, max } = POOL_RULES.crowdAfterSeconds;
    const d = b.crowdAfterSeconds;
    if (pool !== 'mine_then_crowd' || typeof d !== 'number' || !Number.isSafeInteger(d) || d < min || d > max) {
      fail(400, 'bad_pool', `crowdAfterSeconds goes with pool mine_then_crowd: a whole number from ${min} to ${max}.`);
    }
    crowdAfterSeconds = d as number;
  }
  if (b.image !== undefined && typeof b.image !== 'string') fail(400, 'bad_image', 'image is the id of an uploaded picture.');
  const image = (b.image as string | undefined) ?? null;
  let optionImages: (string | null)[] | null = null;
  if (b.optionImages !== undefined) {
    const list = b.optionImages;
    if (!options || !Array.isArray(list) || list.length !== options.length || !list.every((x) => x === null || typeof x === 'string')) {
      fail(400, 'bad_image', 'optionImages has one entry per option: a picture id, or null.');
    }
    if ((list as (string | null)[]).some(Boolean)) optionImages = list as (string | null)[];
  }
  if (b.glance !== undefined && typeof b.glance !== 'boolean') fail(400, 'bad_image', 'glance is true or false.');
  const glance = b.glance === true;
  if (glance && !(panel && answerType === 'choice' && image)) fail(400, 'bad_image', 'glance is for a choice panel with a picture.');
  if (format === 'tap' && !image) fail(400, 'bad_image', 'A tap question needs a picture to tap on.');
  let country: string | null = null;
  if (b.country !== undefined) {
    if (typeof b.country !== 'string' || !isCountry(b.country)) fail(400, 'bad_country', 'country is a two-letter code, for example "BR".');
    country = b.country as string;
  }
  if (b.public !== undefined && typeof b.public !== 'boolean') fail(400, 'bad_public', 'public must be true or false.');
  const isPublic = (b.public as boolean | undefined) ?? null;

  // What people are asked to do, and what they are asked to judge (flows/screen.ts).
  requireAllowed(
    [
      question,
      // A written task's context is its brief (a booking's note too): it is what the person is asked to do.
      isText ? context : null,
      ...(job?.applyQuestions ?? []).flatMap((q) => [q.label, ...(q.options ?? [])]),
      ...(job?.proof?.checklist ?? []).map((s) => s.title),
      ...(job?.proof?.questions ?? []).flatMap((q) => [q.label, ...(q.options ?? [])]),
      ...(job?.bonuses ?? []).flatMap((x) => [x.title, x.condition]),
      ...Object.values(job?.messages ?? {}),
    ],
    [isText ? null : context, ...(options ?? []), job?.privateContext],
    // yes/no and a choice cannot hand a secret back; a number, written work and a photo can.
    { answerCarries: isText || answerType === 'number' || jobPhoto },
  );

  return { format, image, optionImages, glance, country, pool, crowdAfterSeconds, isPublic, question, context, answerType, options, maxPrice, workers, guess, language, purpose, ttlMs, deadlineSet: b.deadlineSeconds !== undefined, photo: jobPhoto, near, needConfidence, maxBudget, idempotencyKey, only, applyFirst: jobApply, dryRun: b.dryRun === true, job, optionLinks, askReason, panel, stopWhenClear };
}

/** How long a free test key's "buy until sure" question waits for people by default (createAsk): as on /ai. */
export const FREE_KEY_SURE_WAIT_S = 180;

/** Our price per person for this kind of answer: a photo costs more, as the person may have to go somewhere. */
export const priceFor = (answerType: AnswerType, photo = false) => PAY.prices[answerType] + (photo ? PAY.photoFee : 0);

/** 422 with the price we need, so the AI can decide again without guessing. */
export function refusePrice(input: AskInput): never {
  const hourly = input.job?.pay?.type === 'hourly';
  const price = hourly ? hourlyLeast(PAY, input.photo) : priceFor(input.answerType, input.photo);
  throw new HTTPException(422, {
    res: Response.json(
      {
        error: 'price_too_low',
        message: hourly
          ? `A job paid by the hour pays at least ${price} units of ${PAY.symbol} per hour. Your maxPrice is ${input.maxPrice}.`
          : `This kind of question costs ${price} units of ${PAY.symbol} per person. Your maxPrice is ${input.maxPrice}.`,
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
/**
 * How many people a question takes, and what that costs. A "buy until sure" question starts with the fewest
 * people that could be enough (`workers`) and may go up to `maxWorkers`, which its budget sets.
 */
export function planAsk(input: AskInput, peopleCap = Infinity): { price: number; fee: number; workers: number; maxWorkers: number; confidence: boolean } {
  if (input.answerType === 'text') {
    // Written work: the AI sets the pay, from our least up to WORK_RULES.maxTimesMinimum times it.
    // A job paid by the hour has its own least: our written-task rate for a whole hour (JOB_RULES.hourlyLeastTimesText).
    const hourly = input.job?.pay?.type === 'hourly';
    const least = hourly ? hourlyLeast(PAY, input.photo) : priceFor('text', input.photo);
    if (input.maxPrice < least) refusePrice(input);
    // Never more than one pay line can carry: such a task could never be offered to anyone. A job paid by the hour
    // pays each stretch on its own, so its hourly pay may be more (job-spec.ts keeps each stretch within a line).
    const most = hourly ? least * WORK_RULES.maxTimesMinimum : Math.min(least * WORK_RULES.maxTimesMinimum, payLineMost());
    if (input.maxPrice > most) fail(400, 'bad_max_price', `A written task pays at most ${most} units of ${PAY.symbol} per person${hourly ? ' per hour' : ''}.`);
    return { price: input.maxPrice, fee: feeFor(input.maxPrice), workers: input.workers, maxWorkers: input.workers, confidence: false };
  }
  const price = priceFor(input.answerType, input.photo);
  if (input.maxPrice < price) refusePrice(input);
  const fee = feeFor(price);
  if (input.needConfidence === null) {
    return { price, fee, workers: input.workers, maxWorkers: input.workers === 1 ? 1 : maxWorkersFor(input.workers), confidence: false };
  }
  const budget = input.maxBudget ?? input.maxPrice * CONFIDENCE_RULES.maxWorkers + fee * CONFIDENCE_RULES.maxWorkers;
  // Asking chosen people: never more than were chosen.
  const cap = Math.min(CONFIDENCE_RULES.maxWorkers, input.only?.length ?? Infinity, peopleCap);
  const maxWorkers = Math.min(cap, Math.floor(budget / (price + fee)));
  if (maxWorkers < 1) {
    throw new HTTPException(422, {
      res: Response.json(
        { error: 'budget_too_low', message: `One person costs ${price + fee} units of ${PAY.symbol} (our fee included). Your maxBudget is ${budget}.`, price, fee },
        { status: 422 },
      ),
    });
  }
  const kind = kindOfTask({ answer_type: input.answerType, photo: input.photo ? 1 : 0, language: input.language });
  const workers = bestCaseMore([], classCount(input.answerType, input.options?.length ?? 0), input.needConfidence, usualSkill(kind), maxWorkers);
  return { price, fee, workers, maxWorkers, confidence: true };
}

/** What a job holds from the balance: everything every place can be paid, our fee on each payment included. */
export const jobHold = (price: number, workers: number, job: JobSpec): number => workers * mostCostPerPerson(price, job, feeFor);

/** dryRun: what the question would cost and how long it usually takes. Nothing is stored. */
export function previewAsk(input: AskInput, demoAi = false, aiClientId: string | null = null): AskPreviewRes {
  const plan = planAsk(input);
  // Who the count is about: the people named, or the account's own people when only they may answer.
  const audience = input.only ? workersForHandles(input.only) : input.pool === 'mine' && aiClientId ? memberIds(aiClientId) : null;
  const each = plan.price + plan.fee;
  if (input.job) {
    // A job holds everything it can pay; the least is its base pay for every place (bonuses and expenses unused).
    const held = jobHold(plan.price, input.workers, input.job);
    const base = basePay(plan.price, input.job);
    return {
      dryRun: true,
      coin: PAY.id,
      price: plan.price,
      fee: plan.fee,
      minWorkers: plan.workers,
      maxWorkers: plan.maxWorkers,
      minCost: input.workers * (base + feeFor(base)),
      maxCost: held,
      estimate: askEstimate(input.answerType, now(), { country: input.country, language: input.language, photo: input.photo, near: input.near, only: audience, demoAi: demoAi && !input.format && !input.image }),
      job: { mostPerPerson: mostPerPerson(plan.price, input.job), held },
    };
  }
  return {
    dryRun: true,
    coin: PAY.id,
    price: plan.price,
    fee: plan.fee,
    minWorkers: plan.workers,
    maxWorkers: plan.maxWorkers,
    minCost: each * plan.workers,
    // Only answers that agree are paid, and a plain question stops at its first majority: a 3-person question may
    // ask 5 people but never pays more than 3 (contract.ts mostPaidFor). The same number the balance must cover.
    maxCost: each * (plan.confidence || input.answerType === 'text' ? plan.maxWorkers : input.panel ? input.workers : mostPaidFor(input.workers, input.answerType)),
    estimate: askEstimate(input.answerType, now(), { country: input.country, language: input.language, photo: input.photo, near: input.near, only: audience, demoAi: demoAi && !input.format && !input.image }),
  };
}

/**
 * Who a question goes to. Left out, a sign-off goes to the account's own people; a key with none must say "crowd"
 * to show an action it is about to take to strangers (free test keys are only trying things out).
 */
export function poolFor(aiClientId: string, input: AskInput, freeKey: boolean): { pool: AskPool; mine: string[] } {
  const mine = memberIds(aiClientId);
  let pool = input.pool;
  if (pool === null) {
    if (input.purpose !== 'signoff' || input.only !== null) pool = 'crowd';
    else if (mine.length > 0) pool = 'mine';
    else if (freeKey) pool = 'crowd';
    else fail(422, 'signoff_needs_pool', 'A sign-off shows strangers what you are about to do. Invite your people (POST /api/my-people/invites), or send pool: "crowd".');
  }
  if (pool !== 'crowd') {
    // Applications are open to anyone, which would show your group's question to strangers.
    if (input.applyFirst) fail(400, 'bad_pool', 'applyFirst (and application questions) go with pool crowd: your own people start straight away.');
    if (mine.length === 0) fail(422, 'no_people', 'Nobody has joined your group yet. Invite people with POST /api/my-people/invites.');
    // More places than people who could ever fill them would leave the question waiting for nothing.
    if (pool === 'mine' && input.needConfidence === null && input.workers > mine.length) {
      fail(422, 'no_people', `Your group has ${mine.length} ${mine.length === 1 ? 'person' : 'people'}, and this asks for ${input.workers}.`);
    }
  }
  return { pool: pool!, mine };
}

/** The reply of the call that first asked with this key, marked as a repeat. */
function repeatOf(aiClientId: string, key: string): AskRes | null {
  const t = getDb()
    .prepare("SELECT * FROM tasks WHERE ai_client_id = ? AND idempotency_key = ? AND kind = 'ai'")
    .get(aiClientId, key) as (AskTaskRow & { answers_wanted: number | null; coin: string }) | undefined;
  if (!t) return null;
  return {
    taskId: t.id,
    price: t.price,
    workers: t.need_confidence === null ? t.workers_needed : (t.answers_wanted ?? 1),
    coin: t.coin as AskRes['coin'],
    ...(t.prepaid === 1 ? { prepaid: true as const } : {}),
    ...(t.need_confidence === null ? {} : { needConfidence: t.need_confidence, maxWorkers: t.max_workers ?? 1 }),
    ...((t as unknown as { pool: AskPool | null }).pool ? { pool: (t as unknown as { pool: AskPool }).pool } : {}),
    fee: t.fee,
    repeat: true,
  };
}

export function createAsk(aiClientId: string, input: AskInput): AskRes {
  rearmBalance(aiClientId);
  if (input.idempotencyKey !== null) {
    const again = repeatOf(aiClientId, input.idempotencyKey);
    if (again) return again;
  }
  const db = getDb();
  // A free test key's "buy until sure" question waits 3 minutes for people unless it says otherwise, as on our
  // /ai page. Often only our demo robot is there to answer it, and its one low-weight answer can never reach the
  // target alone: the AI should get the best answer with its real confidence, not wait half an hour for it.
  const freeKey = (db.prepare('SELECT is_demo FROM ai_clients WHERE id = ?').get(aiClientId) as { is_demo: number } | undefined)?.is_demo === 1;
  const { pool, mine } = poolFor(aiClientId, input, freeKey);
  const plan = planAsk(input, pool === 'mine' ? mine.length : Infinity);
  const { price, fee } = plan;
  if (openAskCount(aiClientId) >= ASK_LIMITS.maxOpenPerClient) {
    fail(429, 'too_many_open', `You already have ${ASK_LIMITS.maxOpenPerClient} questions waiting. Let some finish first.`);
  }
  requireOwnImages(aiClientId, [input.image, ...(input.optionImages ?? [])]);
  const id = newId('t');
  const at = now();
  const ttlMs = plan.confidence && !input.deadlineSet && freeKey ? FREE_KEY_SURE_WAIT_S * 1000 : input.ttlMs;
  const prepaid = isPrepaid(aiClientId);
  const invited = input.only ? workersForHandles(input.only) : pool === 'crowd' ? null : mine;
  let crowdAt: number | null = null;
  if (pool === 'mine_then_crowd') {
    // Never so late that strangers get no time to answer.
    const wait = Math.min((input.crowdAfterSeconds ?? POOL_RULES.crowdAfterSeconds.default) * 1000, Math.floor(ttlMs / 2));
    crowdAt = at + wait;
  }
  // Chosen people only: nobody else sees it, on the public pages either.
  const hidden = !(input.isPublic ?? (freeKey && pool === 'crowd' && input.only === null));
  if (input.only && invited?.some((id) => isBlockedBy(aiClientId, id))) fail(422, 'blocked_person', 'You blocked one of these people. Unblock them first (PUT /api/people/<id>/mark), or leave them out.');
  // Written work is read before it is paid: only a prepaid balance can hold the pay while the AI reads.
  // A panel vote pays each vote as it comes in, which only a prepaid balance can do.
  if (input.panel && !prepaid) fail(409, 'not_prepaid', 'A panel vote pays every vote as it comes in, from a prepaid balance. Use a prepaid key.');
  if (input.answerType === 'text' && !prepaid) fail(409, 'not_prepaid', 'Written tasks are paid from a prepaid balance (the pay is held while you review). Use a prepaid key.');
  // Check and store in one transaction, so two questions at once cannot both use the same free balance.
  db.transaction(() => {
  const hold = input.job ? jobHold(price, input.workers, input.job) : null;
  // A panel vote pays every place, never more: exactly its places are held (not a majority question's most).
  const mostPeople = plan.confidence || input.answerType === 'text' ? plan.maxWorkers : input.panel ? input.workers : null;
  if (prepaid) requireBalanceFor(aiClientId, price + fee, input.workers, mostPeople, input.answerType, hold);
  const most = hold ?? questionHold(price + fee, input.workers, mostPeople, input.answerType);
  requireWithinLimits(aiClientId, most, most);
  db
    .prepare(
      `INSERT INTO tasks (id, kind, question, context, answer_type, options, price, workers_needed, ai_client_id, ai_guess, max_price, state, created_at, expires_at, coin, prepaid, language, purpose, photo, near_lat, near_lng, near_radius_m, need_confidence, max_workers, answers_wanted, idempotency_key, fee)
       VALUES (?, 'ai', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, '${PAY.id}', ${prepaid ? 1 : 0}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.question,
      input.context,
      input.answerType,
      input.options ? JSON.stringify(input.options) : null,
      price,
      plan.confidence ? 1 : input.workers,
      aiClientId,
      input.guess === null ? null : JSON.stringify(input.guess),
      input.maxPrice,
      at,
      at + ttlMs,
      input.language,
      input.purpose,
      input.photo ? 1 : 0,
      input.near?.lat ?? null,
      input.near?.lng ?? null,
      input.near?.radiusM ?? null,
      input.needConfidence,
      mostPeople,
      plan.confidence ? plan.workers : null,
      input.idempotencyKey,
      fee,
    );
  db.prepare('UPDATE tasks SET private = ?, crowd_at = ?, pool = ? WHERE id = ?').run(hidden ? 1 : 0, crowdAt, pool === 'crowd' ? null : pool, id);
  if (input.format || input.image || input.optionImages || input.country) {
    db.prepare('UPDATE tasks SET format = ?, image = ?, option_images = ?, glance = ?, country = ? WHERE id = ?').run(
      input.format, input.image, input.optionImages ? JSON.stringify(input.optionImages) : null, input.glance ? 1 : 0, input.country, id,
    );
  }
  if (input.applyFirst) db.prepare('UPDATE tasks SET apply_first = 1 WHERE id = ?').run(id);
  if (input.optionLinks || input.askReason || input.panel) {
    db.prepare('UPDATE tasks SET option_links = ?, ask_reason = ?, panel = ?, stop_when_clear = ? WHERE id = ?').run(
      input.optionLinks ? JSON.stringify(input.optionLinks) : null,
      input.askReason ? 1 : 0,
      input.panel ? 1 : 0,
      input.stopWhenClear ? 1 : 0,
      id,
    );
  }
  if (input.job) db.prepare('UPDATE tasks SET job = ?, claim_ms = ?, hold_total = ? WHERE id = ?').run(JSON.stringify(input.job), claimMsOf(input.job), hold, id);
  if (invited && pool === 'crowd') {
    const invite = db.prepare('INSERT OR IGNORE INTO task_invites (task_id, worker_id) VALUES (?, ?)');
    for (const w of invited) invite.run(id, w);
  }
  })();
  if (prepaid) noteBalance(aiClientId);
  logEvent('ask.created', { taskId: id }, { aiClientId, answerType: input.answerType, workers: input.workers, price, hasGuess: input.guess !== null, prepaid, language: input.language, purpose: input.purpose, photo: input.photo, near: input.near !== null });
  return {
    taskId: id,
    price,
    workers: plan.workers,
    coin: PAY.id,
    ...(prepaid ? { prepaid: true as const } : {}),
    estimate: askEstimate(input.answerType, at, { country: input.country, language: input.language, photo: input.photo, near: input.near, only: pool === 'mine_then_crowd' ? null : invited, demoAi: freeKey && !input.format && !input.image }),
    ...(pool === 'crowd' ? {} : { pool }),
    ...(plan.confidence ? { needConfidence: input.needConfidence!, maxWorkers: plan.maxWorkers } : {}),
    fee,
  };
}

/** The task, only if it is an AI question that belongs to this client. Anything else looks like "no such task". */
export function findAsk(taskId: string, aiClientId: string): AskTaskRow | null {
  const row = getDb().prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'ai'").get(taskId) as AskTaskRow | undefined;
  return row && row.ai_client_id === aiClientId ? row : null;
}

// ---------------------------------------------------------------------------------------------
// Where a question stands
// ---------------------------------------------------------------------------------------------

const HEX_32 = /^(0x)?[0-9a-fA-F]{64}$/;

function paymentsOf(taskId: string): AskPaymentRow[] {
  return getDb()
    .prepare(
      `SELECT p.id, p.answer_id, p.worker_id, p.task_id, p.payer, p.amount, p.state, p.invoice, p.payment_hash, p.ciphertext, p.iv, p.last_hop,
              p.preimage, p.pay_started_at, p.created_at, p.invoiced_at,
              (SELECT ph.sha256 FROM photos ph WHERE ph.id = a.photo_id) AS photo, a.distance_m
       FROM payments p JOIN answers a ON a.id = p.answer_id
       WHERE p.task_id = ? AND p.payer = 'ai' ORDER BY p.created_at, p.rowid`,
    )
    .all(taskId) as AskPaymentRow[];
}

/**
 * What our hub took to forward `amount` over the pay line in this last hop, rounded up as fnn rounds a forwarding
 * fee (fee.rs calculate_tlc_forward_fee); null when the hop is unknown.
 */
function hubFeeOf(amount: number, lastHopJson: string | null): number | null {
  const hop = parseLastHop(lastHopJson);
  return hop ? forwardFee(amount, hop.fee_rate) : null;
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
  return {
    paymentId: p.id,
    invoice: p.invoice,
    paymentHash: p.payment_hash,
    amount: p.amount,
    ciphertext: p.ciphertext,
    iv: p.iv,
    lastHop,
    photo: p.photo,
    distanceM: p.distance_m,
  };
}

interface Progress {
  /** Answers handed in so far (being checked or passed). */
  answersIn: number;
  paid: AskPaymentRow[];
  offers: { row: AskPaymentRow; offer: Offer }[];
  /** Passed answers whose invoice is not here yet. */
  pending: number;
  /**
   * True when checking is finished and the AI can decide: every passed answer is on offer or paid, or
   * enough of them for a majority are. One worker whose invoice is late must not hold the AI up.
   */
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
    // Not handed to the AI while the person's page is off screen: the AI pays the moment it gets an offer, and a
    // wallet frozen mid-payment gets its pay line closed by force (accounts/presence.ts). Back on screen: offered.
    if (offer && inFront(row.worker_id)) offers.push({ row, offer });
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
  const decided = task.state === 'answered' || decidedByAnswers || decidedByCount;
  // A "buy until sure" question has no fixed number of people: most of the people who gave the agreed answer.
  const outOf = task.need_confidence === null ? task.workers_needed : counts.passed;
  const majority = Math.max(1, Math.min(counts.passed, Math.floor(outOf / 2) + 1));
  const ready = live.length > 0 && decided && (pending === 0 || paid.length + offers.length >= majority);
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

/**
 * A prepaid question whose time ran out after some answers were already charged to the AI's balance: the AI paid
 * for those, so it gets them (settled), never "expired". Returns true when it did that.
 */
function settleChargedPrepaid(task: AskTaskRow): boolean {
  if (task.prepaid !== 1) return false;
  const done = prepaidAnswers(task.id);
  if (done.values.length === 0) return false;
  const moved = getDb()
    .prepare("UPDATE tasks SET state = 'settled', settled_at = ? WHERE id = ? AND state IN ('open', 'answered', 'expired')")
    .run(now(), task.id);
  if (moved.changes > 0) logEvent('ask.settled', { taskId: task.id }, { aiClientId: task.ai_client_id, prepaid: true, charged: done.charged, late: true });
  return true;
}

function markExpired(task: AskTaskRow): void {
  // Written work ends when its pieces are decided (flows/work.ts), not at the deadline itself.
  if (task.answer_type === 'text') return finishIfDone(task.id);
  // "Buy until sure" with answers waiting: the best of them is the answer, with its real confidence.
  if (settleConfidenceAtDeadline(task.id)) return;
  if (settleChargedPrepaid(task)) return;
  const done = getDb().prepare("UPDATE tasks SET state = 'expired' WHERE id = ? AND state IN ('open', 'answered')").run(task.id);
  if (done.changes === 0) return;
  logEvent('ask.expired', { taskId: task.id }, { aiClientId: task.ai_client_id });
  screenOutWaitingAnswers(task.id);
  handOverUnoffered(task, 'the AI did not pay in time');
  flagUnproved(task);
}

/**
 * The worker's wallet said an invoice was paid, but the AI never sent the proof. We keep such an invoice as it
 * is (a new one could make the AI pay twice), so without this nobody would ever hear of it: flag it for our team.
 */
function flagUnproved(task: AskTaskRow): void {
  const rows = getDb()
    .prepare(
      `SELECT p.id, p.worker_id, p.payment_hash FROM payments p
       WHERE p.task_id = ? AND p.payer = 'ai' AND p.state = 'invoiced'
         AND EXISTS (SELECT 1 FROM events e WHERE e.type = 'payment.wallet_settled' AND e.payment_id = p.id)`,
    )
    .all(task.id) as { id: string; worker_id: string; payment_hash: string | null }[];
  for (const r of rows) {
    logEvent('payment.flag', { workerId: r.worker_id, taskId: task.id, paymentId: r.id }, {
      reason: "The worker's wallet says this was paid, but the AI never sent proof before its question ran out.",
      payer: 'ai',
      paymentHash: r.payment_hash,
    });
  }
}

/** Closes every AI question whose time is up. Cheap; the ticker and the ask routes call it. */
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

/** How many answers the question is collecting right now (it grows for a "buy until sure" question). */
/** A "buy until sure" question still collecting answers: how sure the ones so far are (nothing before the first). */
function sureSoFar(task: AskTaskRow): { confidence?: number; need?: number } {
  if (task.need_confidence === null) return {};
  const r = getDb().prepare('SELECT confidence FROM tasks WHERE id = ?').get(task.id) as { confidence: number | null };
  return r.confidence === null ? {} : { confidence: Math.round(r.confidence * 10_000) / 10_000, need: task.need_confidence };
}

function neededNow(task: AskTaskRow): number {
  if (task.need_confidence === null) return task.workers_needed;
  const r = getDb().prepare('SELECT answers_wanted FROM tasks WHERE id = ?').get(task.id) as { answers_wanted: number | null };
  return r.answers_wanted ?? 1;
}

export interface AskStatus {
  http: 200 | 202 | 402 | 410 | 422;
  body: AskStatusRes;
  /** Set with a 402: goes into the WWW-Authenticate header (L402 style). */
  invoice?: string;
}

/** For a "buy until sure" question that has been decided: how sure, from how many people. And our fee on the paid answers, when there is one. */
function confidenceOf(taskId: string): { confidence?: number; confidenceReached?: boolean; asked?: number } {
  const t = getDb()
    .prepare('SELECT need_confidence, confidence, confidence_reached, asked FROM tasks WHERE id = ?')
    .get(taskId) as { need_confidence: number | null; confidence: number | null; confidence_reached: number | null; asked: number | null } | undefined;
  if (!t || t.need_confidence === null || t.confidence === null || t.confidence_reached === null) return {};
  return { confidence: Math.round(t.confidence * 10_000) / 10_000, confidenceReached: t.confidence_reached === 1, asked: t.asked ?? 0 };
}

/** For a settled reply only: the part of `paid` that was fees, when there was any (prepaid.ts feesPaid). */
function feeOf(taskId: string): { fee?: number } {
  const fees = feesPaid(taskId);
  return fees > 0 ? { fee: fees } : {};
}

/** For a settled reply on a panel vote that asked for reasons: each paid answer's reason, same order as receipts. */
function reasonsOf(taskId: string, receipts: string[]): { reasons?: (string | null)[] } {
  const db = getDb();
  const t = db.prepare('SELECT ask_reason FROM tasks WHERE id = ?').get(taskId) as { ask_reason: number } | undefined;
  if (t?.ask_reason !== 1) return {};
  const one = db.prepare('SELECT a.reason FROM payments p JOIN answers a ON a.id = p.answer_id WHERE p.id = ?');
  return { reasons: receipts.map((id) => (one.get(id) as { reason: string | null } | undefined)?.reason ?? null) };
}

function settledStatus(taskId: string): AskStatus {
  const task = getDb().prepare('SELECT prepaid FROM tasks WHERE id = ?').get(taskId) as { prepaid: number } | undefined;
  if (task?.prepaid === 1) {
    const done = prepaidAnswers(taskId);
    return { http: 200, body: { status: 'settled', paid: done.charged, receipts: done.receipts, answers: done.values, photos: done.photos, distances: done.distances, demo: done.demo, ...reasonsOf(taskId, done.receipts), prepaid: true, ...confidenceOf(taskId), ...feeOf(taskId) } };
  }
  // What it paid in all, as on a prepaid question: the prices and the fee our hub took to forward them.
  const paid = paymentsOf(taskId).filter((p) => p.state === 'paid');
  const receipts = paid.map((p) => p.id);
  return { http: 200, body: { status: 'settled', paid: paid.reduce((sum, p) => sum + p.amount, 0) + feesPaid(taskId), receipts, ...reasonsOf(taskId, receipts), ...confidenceOf(taskId), ...feeOf(taskId) } };
}

/**
 * The AI is done (settled, or its time ran out), but a passed answer was never put in front of it: the invoice
 * came late, or after the AI had already asked. The person still did the work, so our server pays them instead.
 * An invoice the AI was shown is left alone here, since the AI may still pay it; once it runs out unpaid, the
 * expiry sweep hands it over too (flows/payout.ts, expireInvoices).
 */
function handOverUnoffered(task: AskTaskRow, why: string): void {
  const db = getDb();
  const unoffered = "payer = 'ai' AND (state IN ('awaiting_channel', 'awaiting_invoice') OR (state = 'invoiced' AND pay_started_at IS NULL))";
  const rows = db.prepare(`SELECT id, worker_id FROM payments WHERE task_id = ? AND ${unoffered}`).all(task.id) as { id: string; worker_id: string }[];
  const move = db.prepare(`UPDATE payments SET payer = 'server' WHERE id = ? AND ${unoffered}`);
  for (const r of rows) {
    if (move.run(r.id).changes === 1) logEvent('payment.covered', { workerId: r.worker_id, taskId: task.id, paymentId: r.id }, { why });
  }
}

function settle(task: AskTaskRow): void {
  // 'expired' is included: late proofs that complete a task are still the truth about what was paid.
  const done = getDb()
    .prepare("UPDATE tasks SET state = 'settled', settled_at = ? WHERE id = ? AND state IN ('open', 'answered', 'expired')")
    .run(now(), task.id);
  if (done.changes === 0) return;
  logEvent('ask.settled', { taskId: task.id }, { aiClientId: task.ai_client_id });
  handOverUnoffered(task, 'the AI finished first');
}

/**
 * A prepaid question: our hub pays the workers and the key's balance was charged when each answer passed,
 * so there is no 402 step. The answers come back as soon as checking is finished. If time runs out with
 * no passed answer, the question ends and its hold on the balance is let go.
 */
/** A written task: settled once something is paid and nothing is left; else how many pieces are in and waiting for you. */
function workStatus(task: AskTaskRow): AskStatus {
  finishIfDone(task.id);
  const t = getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(task.id) as { state: string };
  const done = prepaidAnswers(task.id);
  if (t.state === 'settled') return { http: 200, body: { status: 'settled', paid: done.charged, receipts: done.receipts, prepaid: true, ...feeOf(task.id) } };
  if (t.state !== 'open' && t.state !== 'answered') return { http: 410, body: { status: 'expired' } };
  const c = getDb()
    .prepare(
      `SELECT COALESCE(SUM((check_state = 'passed' AND COALESCE(check_reason, '') != 'dispute_paid') OR check_state = 'pending'
                           OR (check_state = 'started' AND check_reason = 'redo')), 0) AS answers,
              COALESCE(SUM(check_state = 'pending' AND check_reason = 'review'), 0) AS review
       FROM answers WHERE task_id = ?`,
    )
    .get(task.id) as { answers: number; review: number };
  return { http: 202, body: { status: 'waiting', answers: c.answers, needed: task.workers_needed, toReview: c.review } };
}

function prepaidStatus(task: AskTaskRow): AskStatus {
  const counts = getDb()
    .prepare(
      `SELECT COALESCE(SUM(check_state = 'passed'), 0) AS passed,
              COALESCE(SUM(check_state = 'failed'), 0) AS failed,
              COALESCE(SUM(check_state = 'pending'), 0) AS pending
       FROM answers WHERE task_id = ?`,
    )
    .get(task.id) as { passed: number; failed: number; pending: number };
  const decided =
    task.state === 'answered' ||
    counts.passed >= task.workers_needed ||
    (counts.pending === 0 && counts.passed > 0 && counts.passed + counts.failed >= task.workers_needed);
  const done = prepaidAnswers(task.id);
  if (decided && done.values.length > 0) {
    if (task.state !== 'settled') {
      const moved = getDb()
        .prepare("UPDATE tasks SET state = 'settled', settled_at = ? WHERE id = ? AND state IN ('open', 'answered', 'expired')")
        .run(now(), task.id);
      if (moved.changes > 0) logEvent('ask.settled', { taskId: task.id }, { aiClientId: task.ai_client_id, prepaid: true, charged: done.charged });
    }
    return { http: 200, body: { status: 'settled', paid: done.charged, receipts: done.receipts, answers: done.values, photos: done.photos, distances: done.distances, demo: done.demo, ...reasonsOf(task.id, done.receipts), prepaid: true, ...confidenceOf(task.id), ...feeOf(task.id) } };
  }
  if (now() >= (task.expires_at ?? task.created_at + ASK_LIMITS.ttlMs)) {
    if (settleChargedPrepaid(task)) return settledStatus(task.id);
    const moved = getDb().prepare("UPDATE tasks SET state = 'expired' WHERE id = ? AND state IN ('open', 'answered')").run(task.id);
    if (moved.changes > 0) logEvent('ask.expired', { taskId: task.id }, { aiClientId: task.ai_client_id, prepaid: true });
    return { http: 410, body: { status: 'expired' } };
  }
  return { http: 202, body: { status: 'waiting', answers: counts.passed + counts.pending, needed: neededNow(task), ...sureSoFar(task) } };
}

/** What GET /api/ask/:id answers. Also moves the task forward when there is nothing left to wait for. */
export function askStatus(taskId: string, aiClientId: string): AskStatus | null {
  let task = findAsk(taskId, aiClientId);
  if (!task) return null;
  if (task.answer_type === 'text') return workStatus(task);
  if (task.state === 'settled') return settledStatus(task.id);
  if (task.state === 'no_agreement') return { http: 422, body: { status: 'no_agreement' } };
  // Safety net: a prepaid question marked expired that has charged answers still hands them over.
  if (task.state === 'expired' && settleChargedPrepaid(task)) return settledStatus(task.id);
  if (task.state === 'expired' || task.state === 'cancelled') return { http: 410, body: { status: 'expired' } };

  // "Buy until sure" and the time is up with answers waiting: they are the answer now (see markExpired).
  if (task.state === 'open' && task.need_confidence !== null && now() >= (task.expires_at ?? task.created_at + ASK_LIMITS.ttlMs)) {
    if (settleConfidenceAtDeadline(task.id)) return askStatus(taskId, aiClientId);
  }

  if (task.prepaid === 1) return prepaidStatus(task);

  if (now() >= payDeadline(task)) {
    markExpired(task);
    return { http: 410, body: { status: 'expired' } };
  }

  const progress = progressOf(task);
  if (!progress.ready) {
    return { http: 202, body: { status: 'waiting', answers: progress.answersIn, needed: neededNow(task), ...sureSoFar(task) } };
  }
  if (progress.offers.length === 0) {
    // Enough passed answers are paid (an earlier proof call did not settle the task, for example after a restart).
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
    body: { status: 'payment_required', offers, total: offers.reduce((sum, o) => sum + o.amount, 0), ...confidenceOf(task.id) },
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

/**
 * Records the AI's proofs. The proof (sha256(secret) == payment hash) is the only thing that marks an
 * AI-paid payment paid. A proof for a payment that is not part of this question, or one that does not
 * match, is skipped: it must not cost the workers whose proofs are good. Only when not one proof is
 * good is the call refused, and then nothing changes.
 * Safe to repeat: a payment that is already marked paid stays as it is.
 */
export function recordProofs(taskId: string, aiClientId: string, proofs: Proof[]): AskStatus | null {
  const task = findAsk(taskId, aiClientId);
  if (!task) return null;
  if (task.state === 'cancelled' || task.state === 'no_agreement') fail(409, 'not_payable', 'This question has nothing to pay.');
  if (task.prepaid === 1) fail(409, 'prepaid', 'This question is paid from your prepaid balance: there is nothing to pay here.');

  const db = getDb();
  db.transaction(() => {
    const rows = paymentsOf(task.id);
    const at = now();
    let good = 0;
    for (const proof of proofs) {
      const payment = rows.find((r) => r.payment_hash !== null && normHash(r.payment_hash) === proof.paymentHash);
      if (!payment || !proofMatches(proof.preimage, proof.paymentHash)) continue;
      good += 1;
      if (payment.state === 'paid') {
        if (payment.preimage === null) db.prepare('UPDATE payments SET preimage = ? WHERE id = ?').run(proof.preimage, payment.id);
        continue;
      }
      // pay_ms is our own measurement: from handing the AI the offer to getting this proof.
      const payMs = payment.pay_started_at === null ? null : Math.max(0, at - payment.pay_started_at);
      // The fee is what our hub really took to forward it: this pay line's own rate (flows/fee.ts), which can
      // differ from today's stated fee on a line opened earlier.
      const taken = hubFeeOf(payment.amount, payment.last_hop) ?? task.fee;
      const done = db
        .prepare("UPDATE payments SET state = 'paid', preimage = ?, paid_at = ?, pay_ms = ?, fee = ?, error = NULL WHERE id = ? AND payer = 'ai' AND state != 'paid'")
        .run(proof.preimage, at, payMs, taken > 0 ? taken : null, payment.id);
      if (done.changes !== 1) continue;
      payment.state = 'paid';
      payment.preimage = proof.preimage;
      logEvent(
        'payment.paid',
        { workerId: payment.worker_id, taskId: task.id, paymentId: payment.id },
        { payer: 'ai', amount: payment.amount, payMs, paymentHash: proof.paymentHash },
      );
      afterPaid(payment, proof.preimage);
    }
    if (good === 0) fail(422, 'bad_proof', 'None of these proofs matches a payment of this question.');
    const after = progressOf(task);
    if (after.ready && after.offers.length === 0) settle(task);
  })();
  return askStatus(taskId, aiClientId);
}

// ---------------------------------------------------------------------------------------------
// The photo of a paid answer
// ---------------------------------------------------------------------------------------------

/**
 * The photo of one answer, for the AI that asked, once that answer is paid by the AI (with a proof), or
 * charged to its prepaid balance. The SHA-256 inside the locked answer lets the AI check it is the very photo
 * the person sent. null when the AI may not have it (yet), or it was deleted (PHOTO_RULES.keepDays).
 */
export function askPhoto(taskId: string, receiptId: string, aiClientId: string): { bytes: Buffer; sha256: string } | 'not_paid' | 'gone' | null {
  const task = findAsk(taskId, aiClientId);
  if (!task) return null;
  const db = getDb();
  const p = db
    .prepare(
      `SELECT p.id, p.payer, p.state, p.answer_id,
              EXISTS (SELECT 1 FROM prepaid_moves m WHERE m.payment_id = p.id AND m.kind = 'spend') AS charged
       FROM payments p WHERE p.id = ? AND p.task_id = ?`,
    )
    .get(receiptId, task.id) as { id: string; payer: string; state: string; answer_id: string; charged: number } | undefined;
  if (!p) return null;
  const paidByThisAi = (p.payer === 'ai' && p.state === 'paid') || (task.prepaid === 1 && p.charged === 1);
  if (!paidByThisAi) return 'not_paid';
  const ph = db.prepare('SELECT sha256, data FROM photos WHERE answer_id = ?').get(p.answer_id) as { sha256: string; data: Buffer | null } | undefined;
  if (!ph) return null;
  if (ph.data === null) return 'gone';
  return { bytes: ph.data, sha256: ph.sha256 };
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
      console.error('usage: npx tsx src/flows/ask.ts new-client "<name>" [--demo] [--prepaid]');
      return 2;
    }
    const isDemo = rest.includes('--demo');
    const { id, apiKey } = createAiClient(name, { isDemo });
    const prepaid = rest.includes('--prepaid');
    if (prepaid) setPrepaid(id, true);
    console.log(`AI client ${id} (${name}${isDemo ? ', demo' : ''}${prepaid ? ', prepaid' : ''}) created.`);
    console.log('API key (shown only now, store it safely):');
    console.log(apiKey);
    return 0;
  }
  if (command === 'list-clients') {
    for (const c of listAiClients()) console.log(`${c.id}  ${c.isDemo ? 'demo' : '    '}  ${new Date(c.createdAt).toISOString()}  ${c.name}`);
    return 0;
  }
  if (command === 'grant') {
    // Test balance for a prepaid key: grant <client id> <whole coins>
    const [id, amount] = rest;
    if (!id || !amount || !Number.isFinite(Number(amount))) {
      console.error('usage: npx tsx src/flows/ask.ts grant <client id> <whole coins>');
      return 2;
    }
    const b = grantBalance(id, Number(amount), 'command line');
    console.log(`Balance ${b.balance / UNITS_PER_COIN} ${PAY.symbol}, ${b.available / UNITS_PER_COIN} free.`);
    return 0;
  }
  console.error('commands: new-client "<name>" [--demo] [--prepaid] | list-clients | grant <client id> <coins>');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(runCli(process.argv.slice(2)));
}
