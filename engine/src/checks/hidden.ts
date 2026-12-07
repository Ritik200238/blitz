// Hidden checks: tasks with a known right answer, mixed into the normal list (PRD feature 12).
// Pure functions only: no database, no clock. The routes feed them rows and store what they return.
import { HIDDEN_CHECK_MIN_PERCENT, HIDDEN_CHECK_MIN_SEEN, type AnswerValue } from '../contract.ts';

/** Same type and same value. `true` never equals `1`: a yes/no answer and a number are different things. */
export function sameAnswer(a: AnswerValue, b: AnswerValue): boolean {
  return typeof a === typeof b && a === b;
}

/** What the worker's page shows as "trust". percent is null until the first hidden check. */
export function trustOf(seen: number, correct: number): { seen: number; correct: number; percent: number | null } {
  return { seen, correct, percent: seen > 0 ? Math.round((correct / seen) * 100) : null };
}

/**
 * The block rule: only after HIDDEN_CHECK_MIN_SEEN hidden checks, and only under HIDDEN_CHECK_MIN_PERCENT right.
 * Uses whole numbers (correct * 100 < percent * seen) so 75.0% exactly is never blocked by a rounding error.
 */
export function shouldBlock(seen: number, correct: number): boolean {
  return seen >= HIDDEN_CHECK_MIN_SEEN && correct * 100 < HIDDEN_CHECK_MIN_PERCENT * seen;
}

export interface HiddenCheckOutcome {
  correct: boolean;
  seen: number;
  correctCount: number;
  block: boolean;
}

/** Grades one hidden check and returns the worker's new counters. */
export function gradeHiddenCheck(given: AnswerValue, known: AnswerValue, seenBefore: number, correctBefore: number): HiddenCheckOutcome {
  const correct = sameAnswer(given, known);
  const seen = seenBefore + 1;
  const correctCount = correctBefore + (correct ? 1 : 0);
  return { correct, seen, correctCount, block: shouldBlock(seen, correctCount) };
}
