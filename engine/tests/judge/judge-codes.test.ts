// Judge codes: made by an admin, checked by the judge link, with a budget that shows used and left.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { getDb } from '../../src/db.ts';
import { newJudgeCode } from '../../src/judge/codes.ts';
import type { AdminCreateCodeRes, AdminJudgeCodesRes, JudgeCodeCheckRes } from '../../src/judge/judge-api.ts';
import { addJudgeCode, addTaskRow, addWorker, adminHeaders, freshWorld } from './helpers.ts';

let app: ReturnType<typeof buildApp>;
beforeEach(() => {
  freshWorld();
  app = buildApp();
});

const create = (body: unknown) => app.request('/api/admin/judge-codes', { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body) });
const check = async (code: string) => (await (await app.request(`/api/inside/judge-code/${encodeURIComponent(code)}`)).json()) as JudgeCodeCheckRes;

describe('judge codes', () => {
  it('makes a random code that cannot be guessed', () => {
    const codes = new Set(Array.from({ length: 500 }, newJudgeCode));
    expect(codes.size).toBe(500);
    for (const code of codes) expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}(-[2-9A-HJKMNP-TV-Z]{4}){4}$/);
    // 20 characters from 30 = about 98 bits.
    expect(Math.log2(30) * 20).toBeGreaterThan(96);
  });

  it('an admin creates a code with a budget in CKB; it is stored in shannons', async () => {
    const res = await create({ label: '  Judge   Asha ', budgetCoins: 200 });
    expect(res.status).toBe(201);
    const body = (await res.json()) as AdminCreateCodeRes;
    expect(body.code).toMatchObject({ label: 'Judge Asha', budget: 20_000_000_000, used: 0, left: 20_000_000_000, workers: 0, questions: 0 });
    expect(body.link).toBe(`/judge?code=${body.code.code}`);
    expect(getDb().prepare('SELECT code, label, budget, used FROM judge_codes').all()).toEqual([{ code: body.code.code, label: 'Judge Asha', budget: 20_000_000_000, used: 0 }]);
    // The code itself is never written to the feed.
    const events = getDb().prepare('SELECT type, data FROM events').all() as { type: string; data: string | null }[];
    expect(events).toEqual([{ type: 'admin.code_created', data: null }]);
  });

  it('refuses bad labels and budgets', async () => {
    const bad: unknown[] = [
      {}, { label: 'x' }, { budgetCoins: 10 }, { label: '', budgetCoins: 10 }, { label: 'x'.repeat(61), budgetCoins: 10 },
      { label: 'J', budgetCoins: 0 }, { label: 'J', budgetCoins: -5 }, { label: 'J', budgetCoins: '200' }, { label: 'J', budgetCoins: 100_001 },
      { label: 'J', budgetCoins: 0.000000001 }, { label: 7, budgetCoins: 10 },
    ];
    for (const body of bad) expect((await create(body)).status, JSON.stringify(body)).toBe(422);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM judge_codes').get()).toEqual({ n: 0 });
  });

  it('the judge link check says valid and how much budget is left', async () => {
    const code = addJudgeCode('K7QF-9M2X-HT4W-P3RD-8NVB', 20_000_000_000, 5_000_000_000, 'Judge 1');
    expect(await check(code)).toEqual({ valid: true, code, label: 'Judge 1', budget: 20_000_000_000, used: 5_000_000_000, left: 15_000_000_000 });
    // Retyped in lower case with spaces around it: still found, and the stored spelling comes back.
    expect(await check('  k7qf-9m2x-ht4w-p3rd-8nvb ')).toMatchObject({ valid: true, code });
  });

  it('a wrong code is not valid and tells nothing', async () => {
    addJudgeCode('K7QF-9M2X-HT4W-P3RD-8NVB');
    for (const wrong of ['K7QF-9M2X-HT4W-P3RD-8NVC', 'K7QF', 'x'.repeat(500), "' OR 1=1 --", '%']) {
      expect(await check(wrong)).toEqual({ valid: false, code: null, label: null, budget: 0, used: 0, left: 0 });
    }
  });

  it('left never goes below zero when a judge used more than the budget', async () => {
    const code = addJudgeCode('AAAA-BBBB-CCCC-DDDD-EEEE', 100, 250);
    expect(await check(code)).toMatchObject({ valid: true, used: 250, left: 0 });
  });

  it('lists codes with used, left, and who used them', async () => {
    const code = addJudgeCode('AAAA-BBBB-CCCC-DDDD-EEEE', 1000, 400, 'Judge A');
    addJudgeCode('FFFF-GGGG-HHHH-JJJJ-KKKK', 500, 0, 'Judge B');
    addWorker({ judge_code: code });
    addTaskRow({ kind: 'ai', judge_code: code });
    addTaskRow({ kind: 'ai', judge_code: code });
    const body = (await (await app.request('/api/admin/judge-codes', { headers: adminHeaders() })).json()) as AdminJudgeCodesRes;
    expect(body.codes).toHaveLength(2);
    expect(body.codes.find((c) => c.code === code)).toMatchObject({ label: 'Judge A', budget: 1000, used: 400, left: 600, workers: 1, questions: 2 });
    expect(body.codes.find((c) => c.code !== code)).toMatchObject({ label: 'Judge B', used: 0, left: 500, workers: 0, questions: 0 });
  });

  it('an admin can change a budget, but not below what was used', async () => {
    const code = addJudgeCode('AAAA-BBBB-CCCC-DDDD-EEEE', 10 * 1e8, 6 * 1e8);
    const set = (budgetCoins: unknown) => app.request(`/api/admin/judge-codes/${code}/budget`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ budgetCoins }) });
    expect((await set(5)).status).toBe(422);
    expect((await set('50')).status).toBe(422);
    expect((await set(50)).status).toBe(200);
    expect(await check(code)).toMatchObject({ budget: 50 * 1e8, used: 6 * 1e8, left: 44 * 1e8 });
    expect((await app.request('/api/admin/judge-codes/NOPE/budget', { method: 'POST', headers: adminHeaders(), body: '{"budgetCoins":5}' })).status).toBe(404);
  });

  it('an admin can take a code away; it then stops working', async () => {
    const code = addJudgeCode();
    expect((await app.request('/api/inside/summary', { headers: { 'x-judge-code': code } })).status).toBe(200);
    expect((await app.request(`/api/admin/judge-codes/${code}`, { method: 'DELETE', headers: adminHeaders() })).status).toBe(200);
    expect(await check(code)).toMatchObject({ valid: false });
    expect((await app.request('/api/inside/summary', { headers: { 'x-judge-code': code } })).status).toBe(401);
    expect((await app.request(`/api/admin/judge-codes/${code}`, { method: 'DELETE', headers: adminHeaders() })).status).toBe(404);
  });
});

describe('make-code script', () => {
  const run = promisify(execFile);
  const tsx = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

  it('creates a code from the command line and prints it once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-make-code-'));
    const dbPath = path.join(dir, 'test.sqlite');
    try {
      const { stdout } = await run(process.execPath, [tsx, 'src/judge/make-code.ts', '--label', 'Judge from CLI', '--budget', '150', '--site', 'https://blitz.test/'], {
        cwd: process.cwd(),
        env: { ...process.env, DB_PATH: dbPath, TICKER: '0' },
      });
      const code = stdout.match(/Code:\s+(\S+)/)?.[1];
      expect(code).toMatch(/^[2-9A-Z]{4}(-[2-9A-Z]{4}){4}$/);
      expect(stdout.split(code!).length - 1).toBe(2); // once as the code, once inside the link
      expect(stdout).toContain(`https://blitz.test/judge?code=${code}`);
      expect(stdout).toContain('150 CKB');
      const db = new Database(dbPath, { readonly: true });
      try {
        expect(db.prepare('SELECT code, label, budget, used FROM judge_codes').all()).toEqual([{ code, label: 'Judge from CLI', budget: 15_000_000_000, used: 0 }]);
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses a bad budget with a plain message and a failing exit code', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-make-code-'));
    try {
      const err = await run(process.execPath, [tsx, 'src/judge/make-code.ts', '--label', 'X', '--budget', 'lots'], {
        cwd: process.cwd(),
        env: { ...process.env, DB_PATH: path.join(dir, 'test.sqlite'), TICKER: '0' },
      }).catch((e: { code: number; stderr: string }) => e);
      expect((err as { code: number }).code).toBe(1);
      expect((err as { stderr: string }).stderr).toContain('Not made');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
