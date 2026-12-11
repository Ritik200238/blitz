// "Buy until sure" (Toloka's "dynamic overlap"): how sure are we of the answer, given who said what and how
// good each of them is? Pure functions: no database, no clock.
//
// The model is the one-coin Dawid-Skene model, the same one Toloka's open library crowd-kit implements
// (OneCoinDawidSkene; Dawid & Skene 1979, https://doi.org/10.2307/2346806): a person with skill s gives the
// right answer with chance s, and otherwise one of the K-1 wrong answers, each equally likely. With the skills
// known, the chance that answer c is the right one is
//
//     P(c) ∝ prior(c) · ∏ over people ( s  if they said c,  (1 - s) / (K - 1)  if they said something else )
//
// engine/tests/accounts/confidence-crowdkit.test.ts feeds crowd-kit's own fitted skills and priors through this
// file and checks the numbers against crowd-kit's.
import { CONFIDENCE_RULES, SKILL_RULES, type AnswerType, type AnswerValue } from '../contract.ts';

export interface Vote {
  value: AnswerValue;
  /** This person's skill for this kind of task, 0-1 (checks/skill.ts). */
  skill: number;
}

/** `true` and `1` are different answers, so the type is part of the key (same rule as checks/agreement.ts). */
export const valueKey = (v: AnswerValue): string => `${typeof v}:${String(v)}`;

/** How many different answers are possible. A number question has no list: CONFIDENCE_RULES.numberClasses. */
export function classCount(type: AnswerType, optionCount: number): number {
  if (type === 'yes_no') return 2;
  if (type === 'choice') return Math.max(2, optionCount);
  return CONFIDENCE_RULES.numberClasses;
}

export const clampSkill = (s: number): number => Math.min(SKILL_RULES.max, Math.max(SKILL_RULES.min, s));

export interface Ranked {
  value: AnswerValue;
  /** Chance this is the right answer, 0-1. */
  p: number;
  votes: number;
}

/**
 * Every answer somebody gave, most likely first, with the chance it is the right one. Answers nobody gave share
 * what is left. `classes` is raised when people gave more different answers than it says (number questions).
 * `priors`: chance of each answer before anyone spoke, by valueKey; absent means all equally likely.
 * `clamp: false` uses the skills exactly as given (only for checking against crowd-kit).
 */
export function rankAnswers(votes: readonly Vote[], classes: number, opts: { priors?: ReadonlyMap<string, number>; clamp?: boolean } = {}): Ranked[] {
  if (votes.length === 0) return [];
  const groups = new Map<string, { value: AnswerValue; votes: number }>();
  for (const v of votes) {
    const k = valueKey(v.value);
    const g = groups.get(k);
    if (g) g.votes += 1;
    else groups.set(k, { value: v.value, votes: 1 });
  }
  const K = Math.max(classes, groups.size, 2);
  const skills = votes.map((v) => (opts.clamp === false ? v.skill : clampSkill(v.skill)));
  // Logs, so that many people never underflow to 0.
  const logRight = skills.map((s) => Math.log(s));
  const logWrong = skills.map((s) => Math.log((1 - s) / (K - 1)));
  const allWrong = logWrong.reduce((a, b) => a + b, 0);

  const priorOf = (key: string) => opts.priors?.get(key) ?? (opts.priors ? 0 : 1 / K);
  const scored = [...groups.entries()].map(([key, g]) => {
    let log = Math.log(priorOf(key));
    votes.forEach((v, i) => { log += valueKey(v.value) === key ? logRight[i]! : logWrong[i]!; });
    return { ...g, log };
  });
  // The answers nobody gave: each has every person wrong.
  const unseenPrior = opts.priors ? Math.max(0, 1 - [...groups.keys()].reduce((sum, k) => sum + priorOf(k), 0)) : (K - groups.size) / K;
  const unseenLog = unseenPrior > 0 ? Math.log(unseenPrior) + allWrong : -Infinity;

  const top = Math.max(unseenLog, ...scored.map((s) => s.log));
  const total = Math.exp(unseenLog - top) + scored.reduce((sum, s) => sum + Math.exp(s.log - top), 0);
  return scored
    .map((s) => ({ value: s.value, votes: s.votes, p: Math.exp(s.log - top) / total }))
    .sort((a, b) => b.p - a.p || b.votes - a.votes);
}

export type ConfidenceDecision =
  | { status: 'wait' } // nobody answered yet
  | { status: 'ask_more'; confidence: number; more: number } // not sure enough yet and the budget allows more people
  | { status: 'agreed'; winner: AnswerValue; confidence: number; reached: boolean }
  | { status: 'no_agreement'; confidence: number }; // budget used up and two answers are exactly as likely

/** Two chances this close are "the same": no winner is picked on a rounding error. */
const TIE = 1e-9;

/**
 * The fewest more people that could make the leading answer sure enough, if each of them agreed and had the
 * usual skill. Never more than `left` (the budget), never less than 1.
 */
export function bestCaseMore(votes: readonly Vote[], classes: number, need: number, usualSkill: number, left: number): number {
  if (left <= 1) return Math.max(1, left);
  const lead = rankAnswers(votes, classes)[0]?.value ?? true;
  const grown = [...votes];
  for (let k = 1; k <= left; k++) {
    grown.push({ value: lead, skill: usualSkill });
    const p = rankAnswers(grown, classes)[0]!.p;
    if (p >= need - TIE) return k;
  }
  return left;
}

/**
 * What to do now. `need`: how sure the AI asked to be. `maxWorkers`: the most people its budget pays for.
 * `usualSkill`: a typical person's skill for this kind of task (to say how many more to ask at once).
 */
export function decideConfidence(votes: readonly Vote[], rule: { classes: number; need: number; maxWorkers: number; usualSkill: number }): ConfidenceDecision {
  if (votes.length === 0) return { status: 'wait' };
  const ranked = rankAnswers(votes, rule.classes);
  const top = ranked[0]!;
  if (top.p >= rule.need - TIE) return { status: 'agreed', winner: top.value, confidence: top.p, reached: true };
  const left = rule.maxWorkers - votes.length;
  if (left > 0) return { status: 'ask_more', confidence: top.p, more: bestCaseMore(votes, rule.classes, rule.need, rule.usualSkill, left) };
  const second = ranked[1];
  if (second && Math.abs(top.p - second.p) < TIE) return { status: 'no_agreement', confidence: top.p };
  return { status: 'agreed', winner: top.value, confidence: top.p, reached: false };
}

/** Same as decideConfidence, but the time is up: no more people can be asked. */
export function decideConfidenceAtDeadline(votes: readonly Vote[], rule: { classes: number; need: number; usualSkill: number }): ConfidenceDecision {
  return decideConfidence(votes, { ...rule, maxWorkers: votes.length });
}
