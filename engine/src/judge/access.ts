// Who may look at the Inside view: someone with a valid judge code, or an admin. Reading only.
// A judge code never makes anyone an admin: admin routes check the admin password and nothing else.
import type { Context } from 'hono';
import { fail, requireAdmin } from '../session.ts';
import { JUDGE_CODE_HEADER, type JudgeCodeCheckRes } from './judge-api.ts';
import { roGet } from './ro-db.ts';
import { PAY } from '../coin.ts';

export interface JudgeCodeRow { code: string; label: string | null; budget: number; used: number; coin: string; created_at: number }

/** Codes are made in upper case with dashes. People retype them, so spaces and lower case are forgiven. */
export function findJudgeCode(given: string | null | undefined): JudgeCodeRow | null {
  const typed = (given ?? '').trim();
  if (!typed || typed.length > 64) return null;
  const sql = 'SELECT code, label, budget, used, coin, created_at FROM judge_codes WHERE code = ?';
  return roGet<JudgeCodeRow>(sql, typed) ?? roGet<JudgeCodeRow>(sql, typed.toUpperCase()) ?? null;
}

/** A budget is in the coin it was set in. One set before PAY_COIN changed has nothing left until the admin sets it again. */
export const budgetLeft = (row: Pick<JudgeCodeRow, 'budget' | 'used' | 'coin'>) => (row.coin === PAY.id ? Math.max(0, row.budget - row.used) : 0);

export function judgeCodeCheck(given: string): JudgeCodeCheckRes {
  const row = findJudgeCode(given);
  if (!row) return { valid: false, code: null, label: null, budget: 0, used: 0, left: 0 };
  return { valid: true, code: row.code, label: row.label, budget: row.budget, used: row.used, left: budgetLeft(row) };
}

export type InsideViewer = { role: 'judge'; code: string } | { role: 'admin' };

export function requireJudgeOrAdmin(c: Context): InsideViewer {
  const given = c.req.header(JUDGE_CODE_HEADER);
  if (given) {
    const row = findJudgeCode(given);
    if (row) return { role: 'judge', code: row.code };
  }
  if (c.req.header('authorization')) {
    requireAdmin(c); // throws 401 when the password is wrong
    return { role: 'admin' };
  }
  return given
    ? fail(401, 'bad_judge_code', 'This judge code is not valid. Open your judge link again.')
    : fail(401, 'no_judge_code', 'The Inside view needs a judge code. Open your judge link first.');
}
