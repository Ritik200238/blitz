// Grading the test task (PRD feature 6). Pure: the route loads the known answers and stores the result.
import { TEST_MAX_ATTEMPTS, TEST_PASS_CORRECT, type AnswerValue, type TestState } from '../contract.ts';
import { sameAnswer } from './hidden.ts';

export interface TestGrade {
  correct: number;
  total: number;
  passed: boolean;
  /** Per question, for storing each answer's check result. Never sent to the browser. */
  byTask: Map<string, boolean>;
}

/**
 * @param given  taskId -> the worker's (already validated) answer
 * @param known  taskId -> the right answer. A question missing from `given` counts as wrong.
 */
export function gradeTest(given: ReadonlyMap<string, AnswerValue>, known: ReadonlyMap<string, AnswerValue>): TestGrade {
  const byTask = new Map<string, boolean>();
  let correct = 0;
  for (const [taskId, right] of known) {
    const answer = given.get(taskId);
    const ok = answer !== undefined && sameAnswer(answer, right);
    byTask.set(taskId, ok);
    if (ok) correct += 1;
  }
  return { correct, total: known.size, passed: known.size > 0 && correct >= TEST_PASS_CORRECT, byTask };
}

/** State after an attempt: passed stays passed; 'failed' only when no attempt is left; otherwise still 'none' (try again). */
export function testStateAfter(attemptsUsed: number, passed: boolean): TestState {
  if (passed) return 'passed';
  return attemptsUsed >= TEST_MAX_ATTEMPTS ? 'failed' : 'none';
}

export function attemptsLeft(attemptsUsed: number): number {
  return Math.max(0, TEST_MAX_ATTEMPTS - attemptsUsed);
}
