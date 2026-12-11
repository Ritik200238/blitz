// "Buy until sure": the maths (checks/confidence.ts, checks/skill.ts). Numbers worked out by hand in the comments.
import { describe, expect, it } from 'vitest';
import { CONFIDENCE_RULES, SKILL_RULES } from '../../src/contract.ts';
import { bestCaseMore, classCount, decideConfidence, decideConfidenceAtDeadline, rankAnswers } from '../../src/checks/confidence.ts';
import { crowdSkill, skillOf, smooth } from '../../src/checks/skill.ts';

const v = (value: boolean | number, skill = 0.75) => ({ value, skill });
const rule = (need: number, maxWorkers: number, classes = 2) => ({ classes, need, maxWorkers, usualSkill: 0.75 });

describe('how sure are we (rankAnswers)', () => {
  it('one person: as sure as that person is good', () => {
    expect(rankAnswers([v(true, 0.8)], 2)[0]).toMatchObject({ value: true, votes: 1 });
    expect(rankAnswers([v(true, 0.8)], 2)[0]!.p).toBeCloseTo(0.8, 10);
  });
  it('two who agree: 0.75*0.75 / (0.75*0.75 + 0.25*0.25) = 0.9', () => {
    expect(rankAnswers([v(true), v(true)], 2)[0]!.p).toBeCloseTo(0.9, 10);
  });
  it('two equally good people who disagree: 50/50', () => {
    const r = rankAnswers([v(true), v(false)], 2);
    expect(r[0]!.p).toBeCloseTo(0.5, 10);
    expect(r[1]!.p).toBeCloseTo(0.5, 10);
  });
  it('a better person outweighs a weaker one: 0.9*0.4 / (0.9*0.4 + 0.1*0.6) = 0.857', () => {
    const r = rankAnswers([v(true, 0.9), v(false, 0.6)], 2);
    expect(r[0]!.value).toBe(true);
    expect(r[0]!.p).toBeCloseTo(0.36 / 0.42, 10);
  });
  it('more possible answers: agreeing by luck is less likely, so two who agree count for more', () => {
    // K = 4: right 0.75, each wrong answer 0.25/3. Two agree: 0.5625 / (0.5625 + 3 * (0.25/3)^2) = 0.9643
    expect(rankAnswers([v(1), v(1)], 4)[0]!.p).toBeCloseTo(0.5625 / (0.5625 + 3 * (0.25 / 3) ** 2), 10);
  });
  it('answers nobody gave keep a small chance, so the given ones add up to a little under 1', () => {
    const total = rankAnswers([v(0), v(1), v(1), v(2)], 5).reduce((s, x) => s + x.p, 0);
    expect(total).toBeLessThan(1);
    expect(total).toBeGreaterThan(0.95);
  });
  it('true and 1 are different answers', () => {
    expect(rankAnswers([v(true), v(1)], 2)).toHaveLength(2);
  });
  it('no skill is taken as certain or as noise', () => {
    expect(rankAnswers([v(true, 1)], 2)[0]!.p).toBeCloseTo(SKILL_RULES.max, 10);
    expect(rankAnswers([v(true, 0.1)], 2)[0]!.p).toBeCloseTo(SKILL_RULES.min, 10);
  });
  it('500 people do not break the numbers', () => {
    const p = rankAnswers(Array.from({ length: 500 }, () => v(true)), 2)[0]!.p;
    expect(p).toBeGreaterThan(0.999999);
    expect(p).toBeLessThanOrEqual(1);
  });
  it('a number question counts as many possible answers', () => {
    expect(classCount('number', 0)).toBe(CONFIDENCE_RULES.numberClasses);
    expect(classCount('yes_no', 0)).toBe(2);
    expect(classCount('choice', 5)).toBe(5);
  });
});

describe('ask one more, or stop (decideConfidence)', () => {
  it('nobody yet: wait', () => {
    expect(decideConfidence([], rule(0.85, 5))).toEqual({ status: 'wait' });
  });
  it('one good person can be enough', () => {
    expect(decideConfidence([v(true, 0.9)], rule(0.85, 5))).toMatchObject({ status: 'agreed', winner: true, reached: true });
  });
  it('not sure yet: asks the fewest more people that could be enough', () => {
    expect(decideConfidence([v(true)], rule(0.85, 5))).toMatchObject({ status: 'ask_more', more: 1 });
    // 1-1: two more agreeing people are needed to get back to 0.9
    expect(decideConfidence([v(true), v(false)], rule(0.85, 5))).toMatchObject({ status: 'ask_more', more: 2 });
  });
  it('never asks more people than the budget pays for', () => {
    expect(decideConfidence([v(true), v(false)], rule(0.99, 3))).toMatchObject({ status: 'ask_more', more: 1 });
  });
  it('budget used up: the best answer, marked as not reached, with its real confidence', () => {
    const d = decideConfidence([v(true), v(false), v(true)], rule(0.85, 3));
    expect(d).toMatchObject({ status: 'agreed', winner: true, reached: false });
    expect((d as { confidence: number }).confidence).toBeCloseTo(0.75, 10);
  });
  it('budget used up on an exact tie: no agreement', () => {
    expect(decideConfidence([v(true), v(false)], rule(0.85, 2))).toMatchObject({ status: 'no_agreement' });
  });
  it('exactly the asked confidence counts as reached (0.9 from two people)', () => {
    expect(decideConfidence([v(true), v(true)], rule(0.9, 5))).toMatchObject({ status: 'agreed', reached: true });
  });
  it('time is up: decides with the answers it has', () => {
    expect(decideConfidenceAtDeadline([v(true)], { classes: 2, need: 0.95, usualSkill: 0.75 })).toMatchObject({ status: 'agreed', winner: true, reached: false });
  });
  it('how many to ask at the start', () => {
    expect(bestCaseMore([], 2, 0.7, 0.75, 7)).toBe(1);
    expect(bestCaseMore([], 2, 0.85, 0.75, 7)).toBe(2);
    expect(bestCaseMore([], 2, 0.95, 0.75, 7)).toBe(3);
    expect(bestCaseMore([], 2, 0.99, 0.75, 2)).toBe(2);
  });
});

describe('skill (checks/skill.ts)', () => {
  const none = { right: 0, wrong: 0 };
  it('with no proof at all, everyone starts at the same point', () => {
    expect(skillOf({ mineKind: none, mineAll: none, crowdKind: none, crowdAll: none })).toBeCloseTo(SKILL_RULES.startMean, 10);
  });
  it('three lucky answers do not make an expert', () => {
    const s = skillOf({ mineKind: { right: 3, wrong: 0 }, mineAll: { right: 3, wrong: 0 }, crowdKind: none, crowdAll: none });
    expect(s).toBeGreaterThan(SKILL_RULES.startMean);
    expect(s).toBeLessThan(0.9);
  });
  it('a long good record gets close to its own share, and a long bad one falls', () => {
    const good = skillOf({ mineKind: { right: 95, wrong: 5 }, mineAll: { right: 95, wrong: 5 }, crowdKind: none, crowdAll: none });
    const bad = skillOf({ mineKind: { right: 12, wrong: 8 }, mineAll: { right: 12, wrong: 8 }, crowdKind: none, crowdAll: none });
    expect(good).toBeGreaterThan(0.93);
    expect(bad).toBeLessThan(0.68);
  });
  it('good at one kind of task says little about another, but something', () => {
    const other = skillOf({ mineKind: none, mineAll: { right: 40, wrong: 0 }, crowdKind: none, crowdAll: none });
    const same = skillOf({ mineKind: { right: 40, wrong: 0 }, mineAll: { right: 40, wrong: 0 }, crowdKind: none, crowdAll: none });
    expect(other).toBeGreaterThan(SKILL_RULES.startMean);
    expect(same).toBeGreaterThanOrEqual(other);
  });
  it('a newcomer is taken to be as good as the crowd is at this kind of task', () => {
    const hard = { right: 30, wrong: 20 };
    expect(skillOf({ mineKind: none, mineAll: none, crowdKind: hard, crowdAll: hard })).toBeCloseTo(crowdSkill(hard, hard), 10);
    expect(crowdSkill(hard, hard)).toBeLessThan(SKILL_RULES.startMean);
  });
  it('stays inside the limits', () => {
    expect(skillOf({ mineKind: { right: 1000, wrong: 0 }, mineAll: { right: 1000, wrong: 0 }, crowdKind: none, crowdAll: none })).toBe(SKILL_RULES.max);
    expect(skillOf({ mineKind: { right: 0, wrong: 1000 }, mineAll: { right: 0, wrong: 1000 }, crowdKind: none, crowdAll: none })).toBe(SKILL_RULES.min);
    expect(smooth({ right: 0, wrong: 0 }, 0.5, 4)).toBe(0.5);
  });
});
