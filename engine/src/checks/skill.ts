// A person's skill for one kind of task: our estimate that their next answer of that kind is right.
// Pure functions: the numbers come from accounts/skills.ts, which reads them from the answers themselves.
//
// The estimate is a smoothed share (a Beta prior, as in Toloka's skill rules): a person starts from the crowd's
// share and moves toward their own as their checked answers add up, so three lucky answers do not make an expert.
//   the crowd, other kinds   starts at SKILL_RULES.startMean
//   the crowd, this kind     starts at the crowd's share on the other kinds
//   this person, other kinds starts at the crowd's share for this kind
//   this person, this kind   starts at this person's share on the other kinds
import { SKILL_RULES } from '../contract.ts';

/** Checked answers, weighted: a hidden check counts 1, an agreed or outvoted answer SKILL_RULES.agreementWeight. */
export interface Evidence {
  right: number;
  wrong: number;
}

export const NO_EVIDENCE: Evidence = { right: 0, wrong: 0 };

export const smooth = (e: Evidence, startMean: number, startWeight: number): number =>
  (e.right + startMean * startWeight) / (e.right + e.wrong + startWeight);

export const clamp = (s: number): number => Math.min(SKILL_RULES.max, Math.max(SKILL_RULES.min, s));

/** What is left of `all` once `part` is taken out: answers of the other kinds only, so nothing is counted twice. */
const without = (all: Evidence, part: Evidence): Evidence => ({ right: Math.max(0, all.right - part.right), wrong: Math.max(0, all.wrong - part.wrong) });

/** A typical person's skill for this kind of task: what a newcomer is taken to be. `crowdAll` includes `crowdKind`. */
export function crowdSkill(crowdKind: Evidence, crowdAll: Evidence): number {
  const others = smooth(without(crowdAll, crowdKind), SKILL_RULES.startMean, SKILL_RULES.crowdWeight);
  return clamp(smooth(crowdKind, others, SKILL_RULES.crowdWeight));
}

/** `mineAll` includes `mineKind`, and `crowdAll` includes `crowdKind`. */
export function skillOf(e: { mineKind: Evidence; mineAll: Evidence; crowdKind: Evidence; crowdAll: Evidence }): number {
  const crowd = crowdSkill(e.crowdKind, e.crowdAll);
  const mineOthers = smooth(without(e.mineAll, e.mineKind), crowd, SKILL_RULES.personWeight);
  return clamp(smooth(e.mineKind, mineOthers, SKILL_RULES.personWeight));
}
