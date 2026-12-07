// Admin: make and list judge codes. A code gives a judge a reserved budget and the read-only Inside view.
// It never gives admin rights.
import { randomBytes } from 'node:crypto';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { ckbToShannons } from '../util.ts';
import { budgetLeft, findJudgeCode } from './access.ts';
import type { AdminJudgeCode } from './judge-api.ts';

export const LABEL_MAX = 60;
export const BUDGET_MAX_CKB = 100_000;

// No 0/O, 1/I/L or U: a code read aloud or retyped cannot be confused.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * 20 random characters in groups of 4, e.g. "K7QF-9M2X-HT4W-P3RD-8NVB": about 98 bits, so it cannot be guessed.
 * Each character comes from its own random byte; bytes that would favour some characters are thrown away.
 */
export function newJudgeCode(): string {
  const chars: string[] = [];
  const limit = 256 - (256 % ALPHABET.length); // 240: below this every character is equally likely
  while (chars.length < 20) {
    for (const byte of randomBytes(32)) {
      if (byte < limit && chars.length < 20) chars.push(ALPHABET[byte % ALPHABET.length]);
    }
  }
  return [0, 4, 8, 12, 16].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

function checkLabel(label: unknown): string {
  if (typeof label !== 'string' || !label.trim()) return fail(422, 'bad_label', 'Give the code a name, so you know who it is for.');
  const clean = label.trim().replace(/\s+/g, ' ');
  if (clean.length > LABEL_MAX) return fail(422, 'bad_label', `The name is too long (at most ${LABEL_MAX} letters).`);
  return clean;
}

function checkBudget(budgetCkb: unknown): number {
  if (typeof budgetCkb !== 'number' || !Number.isFinite(budgetCkb) || budgetCkb <= 0) return fail(422, 'bad_budget', 'The budget must be a number of CKB above 0.');
  if (budgetCkb > BUDGET_MAX_CKB) return fail(422, 'bad_budget', `The budget is too large (at most ${BUDGET_MAX_CKB} CKB).`);
  const shannons = ckbToShannons(budgetCkb);
  if (shannons < 1) return fail(422, 'bad_budget', 'The budget is too small.');
  return shannons;
}

interface CodeListRow { code: string; label: string | null; budget: number; used: number; created_at: number; workers: number; questions: number }

const CODE_SELECT = `
  SELECT j.code, j.label, j.budget, j.used, j.created_at,
         (SELECT COUNT(*) FROM workers w WHERE w.judge_code = j.code) AS workers,
         (SELECT COUNT(*) FROM tasks t WHERE t.judge_code = j.code) AS questions
  FROM judge_codes j
`;
const toAdminCode = (r: CodeListRow): AdminJudgeCode => ({
  code: r.code, label: r.label, budget: r.budget, used: r.used, left: budgetLeft(r), createdAt: r.created_at, workers: r.workers, questions: r.questions,
});

export function listJudgeCodes(): AdminJudgeCode[] {
  return (getDb().prepare(`${CODE_SELECT} ORDER BY j.created_at DESC, j.rowid DESC`).all() as CodeListRow[]).map(toAdminCode);
}

function getAdminCode(code: string): AdminJudgeCode {
  return toAdminCode(getDb().prepare(`${CODE_SELECT} WHERE j.code = ?`).get(code) as CodeListRow);
}

export function createJudgeCode(input: { label?: unknown; budgetCkb?: unknown }): AdminJudgeCode {
  const label = checkLabel(input.label);
  const budget = checkBudget(input.budgetCkb);
  const code = newJudgeCode();
  getDb().prepare('INSERT INTO judge_codes (code, label, budget, used, created_at) VALUES (?, ?, ?, 0, ?)').run(code, label, budget, now());
  logEvent('admin.code_created'); // the code itself is a secret: it is not written to the feed
  return getAdminCode(code);
}

/** Change a code's budget. It cannot go below what the judge already used. */
export function setJudgeBudget(given: string, budgetCkb: unknown): AdminJudgeCode {
  const row = findJudgeCode(given);
  if (!row) return fail(404, 'no_code', 'No such judge code.');
  const budget = checkBudget(budgetCkb);
  if (budget < row.used) return fail(422, 'bad_budget', 'The budget cannot be less than what this judge already used.');
  getDb().prepare('UPDATE judge_codes SET budget = ? WHERE code = ?').run(budget, row.code);
  logEvent('admin.code_changed');
  return getAdminCode(row.code);
}

/** Take a code away (for example if the link leaked). Workers who already joined with it keep their wallet. */
export function removeJudgeCode(given: string): void {
  const row = findJudgeCode(given);
  if (!row) return fail(404, 'no_code', 'No such judge code.');
  getDb().prepare('DELETE FROM judge_codes WHERE code = ?').run(row.code);
  logEvent('admin.code_removed');
}
