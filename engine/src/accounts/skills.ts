// Skill per person, per kind of task (checks/skill.ts has the maths). Worked out from the answers themselves
// each time, so it can never drift from them (same idea as accounts/levels.ts).
//
// A "kind" is the answer type (or 'photo' for a photo task; written work is always 'text') plus the task's
// language. Written work counts what the AI decided: approved is right, rejected is wrong. What counts as proof:
//   a hidden check (known answer): right or wrong, weight 1
//   an answer on a question several people answered: with the agreed answer or against it, weight agreementWeight
//   an answer given too fast to have been read: wrong, weight 1
// Tests, screen-outs, single-person answers and questions that ended with no agreement say nothing about skill.
// Our demo robot is never part of the crowd and has no skill of its own.
import { SKILL_RULES, type AnswerType, type LanguageCode, type SkillView } from '../contract.ts';
import { getDb } from '../db.ts';
import { NO_EVIDENCE, crowdSkill, skillOf, type Evidence } from '../checks/skill.ts';

export const TOO_FAST_REASON = 'too_fast';

export interface TaskKind {
  kind: AnswerType | 'photo';
  language: string | null;
}

export const kindOfTask = (t: { answer_type: string; photo: number; language: string | null }): TaskKind => ({
  kind: t.answer_type === 'text' ? 'text' : t.photo === 1 ? 'photo' : (t.answer_type as AnswerType),
  language: t.language,
});

const W = SKILL_RULES.agreementWeight;
/**
 * Another PERSON's answer passed on the same question: this answer was agreed with, not just accepted. A "buy until
 * sure" question can close on one answer from a person trusted enough alone, and that must not raise the very
 * skill that let it close (a person's skill would then confirm itself). Our demo robot does not count: its answer
 * is scripted, so agreeing with it says nothing about a person.
 */
const AGREED = `EXISTS (SELECT 1 FROM answers o JOIN workers ow ON ow.id = o.worker_id
  WHERE o.task_id = a.task_id AND o.id != a.id AND o.check_state = 'passed' AND ow.is_demo = 0)`;
/**
 * The same the other way: a "disagreed" answer counts against a person only when at least two people agreed on the
 * other answer. Outvoted by one trusted person alone (or by the robot), one person's skill would set another's.
 */
const OUTVOTED = `(SELECT COUNT(*) FROM answers o JOIN workers ow ON ow.id = o.worker_id
  WHERE o.task_id = a.task_id AND o.check_state = 'passed' AND ow.is_demo = 0) >= 2`;
/** One row per (kind, language): the weighted right and wrong answers. `who` narrows it to one person or to the crowd. */
const evidenceSql = (who: string, perPerson = false) => `
  SELECT ${perPerson ? 'a.worker_id AS worker_id,' : ''} CASE WHEN t.answer_type = 'text' THEN 'text' WHEN t.photo = 1 THEN 'photo' ELSE t.answer_type END AS kind, COALESCE(t.language, '') AS language,
    SUM(CASE
      WHEN a.check_state = 'passed' AND t.kind = 'golden' THEN 1.0
      WHEN a.check_state = 'passed' AND t.answer_type = 'text' THEN 1.0
      WHEN a.check_state = 'passed' AND (t.workers_needed > 1 OR t.need_confidence IS NOT NULL) AND ${AGREED} THEN ${W}
      ELSE 0 END) AS right,
    SUM(CASE
      WHEN a.check_state = 'failed' AND a.check_reason IN ('wrong_known_answer', '${TOO_FAST_REASON}') THEN 1.0
      WHEN a.check_state = 'failed' AND t.answer_type = 'text' AND a.check_reason = 'rejected' THEN 1.0
      WHEN a.check_state = 'failed' AND a.check_reason = 'disagreed' AND ${OUTVOTED} THEN ${W}
      ELSE 0 END) AS wrong,
    SUM(a.check_state IN ('passed', 'failed') AND (
      t.kind = 'golden' OR a.check_reason = '${TOO_FAST_REASON}' OR (a.check_reason = 'disagreed' AND ${OUTVOTED})
      OR (a.check_state = 'passed' AND (t.workers_needed > 1 OR t.need_confidence IS NOT NULL) AND ${AGREED})
      OR (t.answer_type = 'text' AND (a.check_state = 'passed' OR a.check_reason = 'rejected'))
    )) AS checked
  FROM answers a JOIN tasks t ON t.id = a.task_id JOIN workers w ON w.id = a.worker_id
  WHERE t.kind NOT IN ('test', 'tip') AND COALESCE(t.panel, 0) = 0 AND ${who}
  GROUP BY ${perPerson ? '1, 2, 3' : '1, 2'}`;

export interface Row { kind: string; language: string; right: number; wrong: number; checked: number }

const sum = (rows: Row[], pick: (r: Row) => boolean = () => true): Evidence =>
  rows.filter(pick).reduce((e, r) => ({ right: e.right + r.right, wrong: e.wrong + r.wrong }), NO_EVIDENCE);
const same = (k: TaskKind) => (r: Row) => r.kind === k.kind && r.language === (k.language ?? '');

/**
 * The crowd's answers per kind, with each person's share cut down to SKILL_RULES.crowdPerPerson answers' worth:
 * one very active person (good or bad) must not set what a newcomer is taken to be.
 */
export function crowdRows(): Row[] {
  const each = getDb().prepare(evidenceSql('w.is_demo = 0', true)).all() as Row[];
  const out = new Map<string, Row>();
  for (const r of each) {
    const n = r.right + r.wrong;
    const scale = n > SKILL_RULES.crowdPerPerson ? SKILL_RULES.crowdPerPerson / n : 1;
    const key = `${r.kind}|${r.language}`;
    const sumRow = out.get(key) ?? { kind: r.kind, language: r.language, right: 0, wrong: 0, checked: 0 };
    sumRow.right += r.right * scale;
    sumRow.wrong += r.wrong * scale;
    sumRow.checked += r.checked;
    out.set(key, sumRow);
  }
  return [...out.values()];
}
const rowsOf = (workerId: string) => getDb().prepare(evidenceSql('a.worker_id = ?')).all(workerId) as Row[];

/** A typical person's skill for this kind of task. */
export function usualSkill(kind: TaskKind): number {
  const crowd = crowdRows();
  return crowdSkill(sum(crowd, same(kind)), sum(crowd));
}

/** Several people's skill for one kind of task, in one go. The demo robot gets the lowest skill we ever use. */
export function skillsFor(workerIds: readonly string[], kind: TaskKind): Map<string, number> {
  const crowd = crowdRows();
  const crowdKind = sum(crowd, same(kind));
  const crowdAll = sum(crowd);
  const demo = new Set(
    workerIds.length === 0 ? [] : (getDb().prepare(`SELECT id FROM workers WHERE is_demo = 1 AND id IN (${workerIds.map(() => '?').join(',')})`).all(...workerIds) as { id: string }[]).map((r) => r.id),
  );
  const out = new Map<string, number>();
  for (const id of workerIds) {
    if (demo.has(id)) { out.set(id, SKILL_RULES.min); continue; }
    const mine = rowsOf(id);
    out.set(id, skillOf({ mineKind: sum(mine, same(kind)), mineAll: sum(mine), crowdKind, crowdAll }));
  }
  return out;
}

/** "Your skills" on the earnings page: one line per kind of task this person has checked answers for. */
export function skillsView(workerId: string, crowd: Row[] = crowdRows()): SkillView[] {
  const crowdAll = sum(crowd);
  const mine = rowsOf(workerId);
  const mineAll = sum(mine);
  return mine
    .filter((r) => r.checked > 0)
    .map((r) => {
      const k: TaskKind = { kind: r.kind as TaskKind['kind'], language: r.language === '' ? null : r.language };
      const skill = skillOf({ mineKind: { right: r.right, wrong: r.wrong }, mineAll, crowdKind: sum(crowd, same(k)), crowdAll });
      return { kind: k.kind, language: k.language as LanguageCode | null, checked: r.checked, percent: Math.round(skill * 100) };
    })
    .sort((a, b) => b.checked - a.checked || b.percent - a.percent);
}
