// Strict checking of what an admin types when adding a task. Pure: no database, no clock.
// A bad task would be shown to every worker (or would make a hidden check that nobody can pass),
// so anything unclear is refused with a plain message instead of being "fixed" silently.
import { MAJORITY_WORKERS, UNITS_PER_COIN, type AnswerType, type AnswerValue } from '../contract.ts';
import { PAY } from '../coin.ts';
import type { AdminTaskKind } from './judge-api.ts';

export const QUESTION_MIN = 5;
export const QUESTION_MAX = 300;
export const CONTEXT_MAX = 1000;
export const OPTION_MAX = 80;
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = 6;
/** Prices are in shannons. The floor catches "3" typed where "3 CKB" was meant; the ceiling catches a slipped zero. */
// Bounds around the coin's own prices: a tenth of the cheapest up to 100 times the dearest.
export const PRICE_MIN = Math.max(1, Math.floor(PAY.prices.yes_no / 10));
export const PRICE_MAX = PAY.prices.number * 100;

export interface CleanTask {
  kind: AdminTaskKind;
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  price: number;
  workersNeeded: number;
  knownAnswer: AnswerValue | null;
}
export type TaskCheck = { ok: true; task: CleanTask } | { ok: false; field: string; message: string };

const KINDS: readonly AdminTaskKind[] = ['platform', 'golden', 'test'];
const TYPES: readonly AnswerType[] = ['yes_no', 'choice', 'number'];
const FIELDS = ['kind', 'question', 'context', 'answerType', 'options', 'price', 'workersNeeded', 'knownAnswer'];

const bad = (field: string, message: string): TaskCheck => ({ ok: false, field, message });
const absent = (v: unknown) => v === undefined || v === null;

/** Is `value` a valid answer for this answer type? The one rule shared by known answers everywhere. */
export function isValidAnswer(type: AnswerType, value: unknown, options: string[] | null): value is AnswerValue {
  if (type === 'yes_no') return typeof value === 'boolean';
  if (type === 'choice') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < (options?.length ?? 0);
  return typeof value === 'number' && Number.isFinite(value);
}

export function checkTaskInput(input: unknown): TaskCheck {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return bad('body', 'Send the task as a JSON object.');
  const body = input as Record<string, unknown>;
  const unknown = Object.keys(body).find((k) => !FIELDS.includes(k));
  if (unknown) return bad(unknown, `Unknown field "${unknown}".`);

  if (typeof body.kind !== 'string' || !KINDS.includes(body.kind as AdminTaskKind)) return bad('kind', 'Kind must be platform, golden (hidden check) or test.');
  const kind = body.kind as AdminTaskKind;

  if (typeof body.question !== 'string') return bad('question', 'Write the question.');
  const question = body.question.trim().replace(/\s+/g, ' ');
  if (question.length < QUESTION_MIN) return bad('question', `The question is too short (at least ${QUESTION_MIN} letters).`);
  if (question.length > QUESTION_MAX) return bad('question', `The question is too long (at most ${QUESTION_MAX} letters).`);

  let context: string | null = null;
  if (!absent(body.context)) {
    if (typeof body.context !== 'string') return bad('context', 'The extra text must be text.');
    const trimmed = body.context.trim();
    if (trimmed.length > CONTEXT_MAX) return bad('context', `The extra text is too long (at most ${CONTEXT_MAX} letters).`);
    context = trimmed || null;
  }

  if (typeof body.answerType !== 'string' || !TYPES.includes(body.answerType as AnswerType)) return bad('answerType', 'Answer type must be yes_no, choice or number.');
  const answerType = body.answerType as AnswerType;

  let options: string[] | null = null;
  if (answerType === 'choice') {
    if (!Array.isArray(body.options)) return bad('options', `A choice task needs ${OPTIONS_MIN} to ${OPTIONS_MAX} options.`);
    if (body.options.length < OPTIONS_MIN || body.options.length > OPTIONS_MAX) return bad('options', `A choice task needs ${OPTIONS_MIN} to ${OPTIONS_MAX} options (got ${body.options.length}).`);
    const cleaned: string[] = [];
    for (const raw of body.options as unknown[]) {
      if (typeof raw !== 'string') return bad('options', 'Every option must be text.');
      const option = raw.trim().replace(/\s+/g, ' ');
      if (!option) return bad('options', 'An option is empty.');
      if (option.length > OPTION_MAX) return bad('options', `An option is too long (at most ${OPTION_MAX} letters).`);
      if (cleaned.some((o) => o.toLowerCase() === option.toLowerCase())) return bad('options', `The option "${option}" is there twice.`);
      cleaned.push(option);
    }
    options = cleaned;
  } else if (!absent(body.options) && !(Array.isArray(body.options) && body.options.length === 0)) {
    return bad('options', 'Only a choice task has options.');
  }

  let price = PAY.prices[answerType];
  if (!absent(body.price)) {
    if (typeof body.price !== 'number' || !Number.isInteger(body.price)) return bad('price', 'The price must be a whole number of units (1 coin = 100,000,000).');
    if (body.price < PRICE_MIN || body.price > PRICE_MAX) return bad('price', `The price must be between ${PRICE_MIN / UNITS_PER_COIN} and ${PRICE_MAX / UNITS_PER_COIN} ${PAY.symbol}.`);
    price = body.price;
  }

  let workersNeeded = 1;
  if (!absent(body.workersNeeded)) {
    if (body.workersNeeded !== 1 && body.workersNeeded !== MAJORITY_WORKERS) return bad('workersNeeded', `Workers must be 1, or ${MAJORITY_WORKERS} for "majority wins".`);
    // A task with a known answer is checked against that answer, so agreement between workers has no meaning there.
    if (kind !== 'platform' && body.workersNeeded !== 1) return bad('workersNeeded', 'Hidden checks and test questions are answered by one worker at a time.');
    workersNeeded = body.workersNeeded;
  }

  let knownAnswer: AnswerValue | null = null;
  if (kind === 'platform') {
    if (!absent(body.knownAnswer)) return bad('knownAnswer', 'A normal task has no known answer. Use kind "golden" for a hidden check.');
  } else {
    if (absent(body.knownAnswer)) return bad('knownAnswer', 'A hidden check or test question needs its right answer.');
    if (!isValidAnswer(answerType, body.knownAnswer, options)) {
      const want = answerType === 'yes_no' ? 'true or false' : answerType === 'choice' ? `the number of one of the options (0 to ${(options?.length ?? 1) - 1})` : 'a number';
      return bad('knownAnswer', `The right answer must be ${want}.`);
    }
    knownAnswer = body.knownAnswer;
  }

  return { ok: true, task: { kind, question, context, answerType, options, price, workersNeeded, knownAnswer } };
}
