// "Answers are data, never text."
// A person's answer can only ever be one of three small things: yes/no, the position of an option,
// or a number. These checks are the wall between what a stranger typed and what an AI model reads:
// anything that is not exactly one of those is dropped, so there is nothing a worker could write that
// would reach the model as instructions.
import type { AnswerType, AnswerValue } from './wire.ts';

export const ANSWER_TYPES: readonly AnswerType[] = ['yes_no', 'choice', 'number'];

export function isAnswerType(v: unknown): v is AnswerType {
  return typeof v === 'string' && (ANSWER_TYPES as readonly string[]).includes(v);
}

/** True only for a value that is a possible answer to this kind of question. */
export function isValidAnswer(type: AnswerType, value: unknown, optionCount: number): value is AnswerValue {
  if (type === 'yes_no') return typeof value === 'boolean';
  if (type === 'choice') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < optionCount;
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return false;
}

/** Same type and same value. `true` is never equal to `1`. */
export const sameAnswer = (a: AnswerValue, b: AnswerValue) => typeof a === typeof b && a === b;

/**
 * The value more than half of the asked workers gave, or null.
 * `asked` is how many workers the AI asked for, not how many answers came back: 1 answer out of 3
 * asked is not a majority, however sure it sounds.
 */
export function agreedAnswer(values: AnswerValue[], asked: number): { value: AnswerValue; votes: number } | null {
  let best: { value: AnswerValue; votes: number } | null = null;
  for (const v of values) {
    const votes = values.filter((other) => sameAnswer(other, v)).length;
    if (!best || votes > best.votes) best = { value: v, votes };
  }
  return best && best.votes * 2 > asked ? best : null;
}

/** Ids come from the server. They are only passed on if they look like ids, so they cannot carry text either. */
export const isSafeId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
