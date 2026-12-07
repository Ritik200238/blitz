// The one gate every submitted answer goes through (PRD feature 8: answers are data, never text).
// Pure: no database, no clock. If this returns ok, the value is exactly a boolean, an option index
// or a finite number. Everything else (strings, objects, arrays, null, NaN) is refused, which is
// what makes free text impossible to submit or to pass on to an AI.
import type { AnswerType, AnswerValue } from '../contract.ts';

export type Validation = { ok: true; value: AnswerValue } | { ok: false; reason: string };

const no = (reason: string): Validation => ({ ok: false, reason });

export function isAnswerType(t: unknown): t is AnswerType {
  return t === 'yes_no' || t === 'choice' || t === 'number';
}

/**
 * @param type     the task's answer type (from the tasks row, never from the request)
 * @param value    whatever the request body carried
 * @param options  the task's options (only used for `choice`)
 */
export function validateAnswer(type: unknown, value: unknown, options: readonly unknown[] | null | undefined): Validation {
  switch (type) {
    case 'yes_no':
      // Only the two real booleans. "true", 1 and 0 are refused: guessing what the sender meant is how text sneaks in.
      return typeof value === 'boolean' ? { ok: true, value } : no('A yes/no answer must be true or false.');

    case 'choice': {
      if (!Array.isArray(options) || options.length === 0) return no('This task has no options to choose from.');
      if (typeof value !== 'number' || !Number.isInteger(value)) return no('A choice answer must be the number of one option.');
      if (value < 0 || value >= options.length) return no('That option does not exist.');
      return { ok: true, value };
    }

    case 'number':
      // typeof NaN and Infinity is 'number', so isFinite is the real test.
      return typeof value === 'number' && Number.isFinite(value) ? { ok: true, value } : no('A number answer must be a real number.');

    default:
      return no('Unknown answer type.');
  }
}
