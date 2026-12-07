// The check rules as pure functions: hidden checks and the block rule, agreement, the test task grade.
import { describe, expect, it } from 'vitest';
import {
  HIDDEN_CHECK_MIN_PERCENT,
  HIDDEN_CHECK_MIN_SEEN,
  MAJORITY_MAX_WORKERS,
  MAJORITY_WORKERS,
  TEST_MAX_ATTEMPTS,
  type AnswerValue,
} from '../../src/contract.ts';
import { answersWanted, decideAgreement, hasFreeSlot, maxWorkersFor } from '../../src/checks/agreement.ts';
import { gradeHiddenCheck, sameAnswer, shouldBlock, trustOf } from '../../src/checks/hidden.ts';
import { attemptsLeft, gradeTest, testStateAfter } from '../../src/checks/test-task.ts';

describe('the rule numbers these tests assume', () => {
  it('are the ones in the contract', () => {
    expect([HIDDEN_CHECK_MIN_SEEN, HIDDEN_CHECK_MIN_PERCENT, MAJORITY_WORKERS, MAJORITY_MAX_WORKERS, TEST_MAX_ATTEMPTS]).toEqual([7, 75, 3, 5, 2]);
  });
});

describe('sameAnswer', () => {
  it('compares value and type', () => {
    expect(sameAnswer(true, true)).toBe(true);
    expect(sameAnswer(false, true)).toBe(false);
    expect(sameAnswer(2, 2)).toBe(true);
    expect(sameAnswer(2, 3)).toBe(false);
    expect(sameAnswer(1, true)).toBe(false); // 1 is not "yes"
    expect(sameAnswer(0, false)).toBe(false);
  });
});

describe('block rule: 7 hidden checks, under 75%', () => {
  it('never blocks before 7 hidden checks, however bad', () => {
    for (let seen = 0; seen < 7; seen++) expect(shouldBlock(seen, 0)).toBe(false);
  });
  it('at exactly 7: 5 right (71%) is blocked, 6 right (86%) is not', () => {
    expect(shouldBlock(7, 5)).toBe(true);
    expect(shouldBlock(7, 6)).toBe(false);
    expect(shouldBlock(7, 7)).toBe(false);
    expect(shouldBlock(7, 0)).toBe(true);
  });
  it('exactly 75% is not blocked; just under is', () => {
    expect(shouldBlock(8, 6)).toBe(false); // 75.0%
    expect(shouldBlock(8, 5)).toBe(true); // 62.5%
    expect(shouldBlock(12, 9)).toBe(false); // 75.0%
    expect(shouldBlock(12, 8)).toBe(true); // 66.7%
    expect(shouldBlock(100, 75)).toBe(false);
    expect(shouldBlock(100, 74)).toBe(true);
    expect(shouldBlock(400, 299)).toBe(true); // 74.75%: must not be rounded up to 75
  });
  it('gradeHiddenCheck counts the answer and applies the rule', () => {
    expect(gradeHiddenCheck(true, true, 0, 0)).toEqual({ correct: true, seen: 1, correctCount: 1, block: false });
    expect(gradeHiddenCheck(false, true, 0, 0)).toEqual({ correct: false, seen: 1, correctCount: 0, block: false });
    // the 7th check decides: 5 of 6 so far, a miss makes 5/7 = 71% -> block
    expect(gradeHiddenCheck(1, 2, 6, 5)).toEqual({ correct: false, seen: 7, correctCount: 5, block: true });
    // 5 of 6 so far, a hit makes 6/7 = 86% -> fine
    expect(gradeHiddenCheck(2, 2, 6, 5)).toEqual({ correct: true, seen: 7, correctCount: 6, block: false });
    // a right answer can still be the one that completes a bad record: 4 of 6, a hit makes 5/7 = 71%
    expect(gradeHiddenCheck(2, 2, 6, 4)).toEqual({ correct: true, seen: 7, correctCount: 5, block: true });
    // 6 seen, all wrong: still not looked at
    expect(gradeHiddenCheck(false, true, 5, 0).block).toBe(false);
  });
  it('trust shows seen, correct and a whole percent (null before the first check)', () => {
    expect(trustOf(0, 0)).toEqual({ seen: 0, correct: 0, percent: null });
    expect(trustOf(7, 5)).toEqual({ seen: 7, correct: 5, percent: 71 });
    expect(trustOf(8, 6)).toEqual({ seen: 8, correct: 6, percent: 75 });
    expect(trustOf(3, 3)).toEqual({ seen: 3, correct: 3, percent: 100 });
  });
});

describe('agreement: majority of 3, up to 5', () => {
  const decide = (values: AnswerValue[], needed = 3) => decideAgreement(values, needed);

  it('waits until 3 answers are in', () => {
    expect(decide([])).toEqual({ status: 'wait' });
    expect(decide([true])).toEqual({ status: 'wait' });
    expect(decide([true, true])).toEqual({ status: 'wait' }); // 2 agreeing is not enough before the 3rd arrives
  });
  it('3 agree', () => {
    expect(decide([true, true, true])).toEqual({ status: 'agreed', winner: true });
    expect(decide([2, 2, 2])).toEqual({ status: 'agreed', winner: 2 });
  });
  it('2 against 1: the 2 win', () => {
    expect(decide([true, false, true])).toEqual({ status: 'agreed', winner: true });
    expect(decide([false, false, true])).toEqual({ status: 'agreed', winner: false });
    expect(decide([0, 1, 1])).toEqual({ status: 'agreed', winner: 1 });
  });
  it('1-1-1: ask more', () => {
    expect(decide([0, 1, 2])).toEqual({ status: 'ask_more' });
    expect(decide([10, 11, 12])).toEqual({ status: 'ask_more' });
  });
  it('4 answers: 2-1-1 and 2-2 are still no majority, 3-1 is', () => {
    expect(decide([0, 1, 2, 0])).toEqual({ status: 'ask_more' });
    expect(decide([0, 1, 0, 1])).toEqual({ status: 'ask_more' });
    expect(decide([0, 1, 0, 0])).toEqual({ status: 'agreed', winner: 0 });
  });
  it('5 answers: 3 of 5 win', () => {
    expect(decide([0, 1, 2, 0, 0])).toEqual({ status: 'agreed', winner: 0 });
    expect(decide([0, 1, 2, 1, 1])).toEqual({ status: 'agreed', winner: 1 });
  });
  it('5 answers without a majority: no agreement', () => {
    expect(decide([0, 1, 2, 0, 1])).toEqual({ status: 'no_agreement' }); // 2-2-1
    expect(decide([0, 1, 2, 0, 3])).toEqual({ status: 'no_agreement' }); // 2-1-1-1
    expect(decide([0, 1, 2, 3, 4])).toEqual({ status: 'no_agreement' }); // all different
  });
  it('true and 1 are different answers', () => {
    expect(decide([true, 1, true])).toEqual({ status: 'agreed', winner: true });
    expect(decide([true, 1, 0])).toEqual({ status: 'ask_more' });
  });
  it('how many answers a task wants, and whether a place is free', () => {
    expect(maxWorkersFor(3)).toBe(5);
    expect(maxWorkersFor(1)).toBe(5);
    expect(answersWanted(0, 3)).toBe(3);
    expect(answersWanted(2, 3)).toBe(3);
    expect(answersWanted(3, 3)).toBe(5); // still open after 3 means: no majority yet
    expect(answersWanted(4, 3)).toBe(5);
    // single-worker task: free only while nobody else is on it and nobody answered
    expect(hasFreeSlot(0, 0, 1)).toBe(true);
    expect(hasFreeSlot(0, 1, 1)).toBe(false);
    // 3-worker task
    expect(hasFreeSlot(0, 2, 3)).toBe(true);
    expect(hasFreeSlot(0, 3, 3)).toBe(false);
    expect(hasFreeSlot(2, 1, 3)).toBe(false);
    expect(hasFreeSlot(3, 0, 3)).toBe(true); // no majority after 3: a 4th may come
    expect(hasFreeSlot(3, 2, 3)).toBe(false);
    expect(hasFreeSlot(5, 0, 3)).toBe(false);
  });
});

describe('test task grade', () => {
  const known = new Map<string, AnswerValue>([
    ['a', true],
    ['b', 2],
    ['c', 30],
  ]);
  it('all 3 right passes', () => {
    const g = gradeTest(new Map<string, AnswerValue>([['a', true], ['b', 2], ['c', 30]]), known);
    expect(g).toMatchObject({ correct: 3, total: 3, passed: true });
  });
  it('2 of 3 fails', () => {
    const g = gradeTest(new Map<string, AnswerValue>([['a', true], ['b', 1], ['c', 30]]), known);
    expect(g).toMatchObject({ correct: 2, total: 3, passed: false });
    expect(g.byTask.get('b')).toBe(false);
  });
  it('a missing answer counts as wrong; an answer of the wrong type is wrong', () => {
    expect(gradeTest(new Map<string, AnswerValue>([['a', true], ['b', 2]]), known)).toMatchObject({ correct: 2, passed: false });
    expect(gradeTest(new Map<string, AnswerValue>([['a', 1], ['b', 2], ['c', 30]]), known)).toMatchObject({ correct: 2, passed: false });
  });
  it('no questions can never be a pass', () => {
    expect(gradeTest(new Map(), new Map()).passed).toBe(false);
  });
  it('state and tries left after an attempt', () => {
    expect(testStateAfter(1, true)).toBe('passed');
    expect(testStateAfter(1, false)).toBe('none'); // one more try
    expect(testStateAfter(2, false)).toBe('failed');
    expect(testStateAfter(2, true)).toBe('passed');
    expect([attemptsLeft(0), attemptsLeft(1), attemptsLeft(2), attemptsLeft(3)]).toEqual([2, 1, 0, 0]);
  });
});
