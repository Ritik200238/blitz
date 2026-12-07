// Agreement check (PRD feature 12, Toloka's "majority vote"): several workers answer the same
// task and the answer most of them give wins. Pure functions: the route passes in the answers.
import { MAJORITY_MAX_WORKERS, type AnswerValue } from '../contract.ts';

export type AgreementDecision =
  | { status: 'wait' } // fewer answers than the task asked for
  | { status: 'ask_more' } // enough answers, but no majority yet and we may still ask more workers
  | { status: 'agreed'; winner: AnswerValue }
  | { status: 'no_agreement' }; // asked the most we ever ask and still no majority

/** `true` and `1` must land in different groups, so the type is part of the key. */
const groupKey = (v: AnswerValue) => `${typeof v}:${String(v)}`;

/** The most workers we ever ask for one task. A task that itself asks for more than the usual cap keeps its own number. */
export function maxWorkersFor(needed: number): number {
  return Math.max(needed, MAJORITY_MAX_WORKERS);
}

/**
 * How many answers the task wants right now: `needed` until that many are in; after that the
 * task is only still open because there was no majority, so we ask up to the cap.
 */
export function answersWanted(submitted: number, needed: number): number {
  return submitted < needed ? needed : maxWorkersFor(needed);
}

/**
 * May one more worker take this task? Answers already in, plus workers who are on it right now,
 * must stay under what the task wants. For a single-worker task this is the rule "hidden once
 * someone else has started it or answered it".
 */
export function hasFreeSlot(submitted: number, othersWorkingNow: number, needed: number): boolean {
  return submitted + othersWorkingNow < answersWanted(submitted, needed);
}

/**
 * Majority means MORE than half of the answers given so far agree (2 of 3, 3 of 4, 3 of 5).
 * A tie or a split (1-1-1, 2-2, 2-2-1) is not a majority.
 */
export function decideAgreement(values: readonly AnswerValue[], needed: number): AgreementDecision {
  const n = values.length;
  if (n < needed) return { status: 'wait' };

  const counts = new Map<string, { value: AnswerValue; count: number }>();
  for (const v of values) {
    const k = groupKey(v);
    const g = counts.get(k);
    if (g) g.count += 1;
    else counts.set(k, { value: v, count: 1 });
  }
  let top: { value: AnswerValue; count: number } | undefined;
  for (const g of counts.values()) if (!top || g.count > top.count) top = g;

  if (top && top.count * 2 > n) return { status: 'agreed', winner: top.value };
  return n < maxWorkersFor(needed) ? { status: 'ask_more' } : { status: 'no_agreement' };
}
