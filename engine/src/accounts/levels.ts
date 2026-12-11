// Trust levels (PRD feature 5): good work opens better-paid tasks. The level is worked out from the answers
// themselves each time, so it can never drift from them.
import { PHOTO_RULES, TRUST_LEVELS, type LevelView, type TrustLevel } from '../contract.ts';
import { getDb } from '../db.ts';

/** answers.check_reason of an answer that came in after its task closed (pay if screened out). */
export const SCREENED_OUT = 'screened_out';

export interface WorkRecord {
  passed: number;
  failed: number;
}

/**
 * Judged answers to real work. The test does not count; waiting answers and screen-outs say nothing about quality;
 * a tip is a gift, not an answer (flows/tips.ts stores it as one so it is paid the same way), so it never counts:
 * otherwise a key could tip someone up the levels one unit at a time.
 */
export function recordOf(workerId: string): WorkRecord {
  return getDb()
    .prepare(
      `SELECT COALESCE(SUM(a.check_state = 'passed'), 0) AS passed,
              COALESCE(SUM(a.check_state = 'failed' AND COALESCE(a.check_reason, '') != ?), 0) AS failed
       FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.worker_id = ? AND t.kind NOT IN ('test', 'tip')`,
    )
    .get(SCREENED_OUT, workerId) as WorkRecord;
}

/** The highest level whose rule is met. Whole numbers, so exactly 90% is never lost to rounding. */
export function levelFor({ passed, failed }: WorkRecord): TrustLevel {
  let level: TrustLevel = 1;
  for (const l of TRUST_LEVELS) {
    if (passed >= l.minPassed && passed * 100 >= l.minPercent * (passed + failed)) level = l.level;
  }
  return level;
}

export const levelOfWorker = (workerId: string): TrustLevel => levelFor(recordOf(workerId));

/** Photo tasks need a track record (judges trying the product are let in). */
export const mayTakePhotoTasks = (w: { judge_code: string | null }, level: TrustLevel): boolean => w.judge_code != null || level >= PHOTO_RULES.minLevel;

export function levelView(workerId: string): LevelView {
  const record = recordOf(workerId);
  const level = levelFor(record);
  const next = TRUST_LEVELS.find((l) => l.level > level) ?? null;
  const judged = record.passed + record.failed;
  return {
    level,
    passed: record.passed,
    percent: judged === 0 ? null : Math.floor((record.passed * 100) / judged),
    next: next && { level: next.level, needPassed: Math.max(0, next.minPassed - record.passed), minPercent: next.minPercent },
  };
}
