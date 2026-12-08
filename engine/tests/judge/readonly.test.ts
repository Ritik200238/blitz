// "No button on the Inside view can move money" (BUILD-PLAN 7.2), checked four ways:
//  1. the code the Inside view is made of cannot reach anything that pays or writes (import check);
//  2. every Inside route is a GET;
//  3. the read-only database door refuses writes;
//  4. calling every Inside route changes no row and sends only read methods to the wallets.
// Also: known answers never leave the admin API.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { getDb } from '../../src/db.ts';
import { READ_METHODS } from '../../src/judge/hub-read.ts';
import { NotReadOnlySqlError, roAll, roGet, roPrepare } from '../../src/judge/ro-db.ts';
import { insideRoutes } from '../../src/routes/inside.ts';
import {
  AI_PUBKEY, addAnswer, addEvent, addJudgeCode, addPayment, addTaskRow, addWorker, adminHeaders, databaseSnapshot, freshWorld, judgeHeaders,
  type FakeWallets,
} from './helpers.ts';

const SRC = path.resolve(process.cwd(), 'src');

/** Every source file reachable from `entry` through relative imports (our own code only). */
function reachable(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    seen.set(file, text);
    for (const m of text.matchAll(/(?:import|export)\s[^;]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      visit(path.resolve(path.dirname(file), m[1] ?? m[2]));
    }
  };
  visit(entry);
  return seen;
}
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, '/');

describe('inside view: read-only by construction', () => {
  const files = reachable(path.join(SRC, 'routes', 'inside.ts'));
  const names = [...files.keys()].map(rel).sort();

  it('is built only from the read-only judge modules and the frozen shared files', () => {
    const allowed = new Set([
      'routes/inside.ts',
      'judge/access.ts', 'judge/feed.ts', 'judge/summary.ts', 'judge/paylines.ts', 'judge/watcher.ts', 'judge/nodes.ts',
      'judge/hub-read.ts', 'judge/rpc-transport.ts', 'judge/ro-db.ts', 'judge/explorer.ts', 'judge/ckb-address.ts', 'judge/judge-api.ts', 'judge/funnel.ts',
      // coin.ts: the pay coin's constants and pure helpers (imports only config.ts and contract.ts).
      'db.ts', 'schema.ts', 'config.ts', 'session.ts', 'util.ts', 'contract.ts', 'coin.ts',
    ]);
    expect(names.filter((n) => !allowed.has(n))).toEqual([]);
    // In particular: nothing that pays, opens pay lines, writes events or belongs to the admin side.
    for (const n of names) {
      expect(n).not.toMatch(/^(fiber|flows)\//);
      expect(n).not.toMatch(/^(events|ticker)\.ts$/);
      expect(n).not.toMatch(/^judge\/(tasks|codes|flags|budget|chain-read|make-code)\.ts$/);
    }
  });

  it('none of its own modules write to the database or call the database directly', () => {
    for (const [file, text] of files) {
      const name = rel(file);
      if (!name.startsWith('judge/') && name !== 'routes/inside.ts') continue;
      // Strip comments so words in explanations do not count.
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code, name).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA|ATTACH|VACUUM)\b/);
      if (name !== 'judge/ro-db.ts') expect(code, `${name} must go through ro-db.ts`).not.toMatch(/\bgetDb\b/);
      expect(code, name).not.toMatch(/\blogEvent\b|\.exec\(|\.run\(|\.transaction\(/);
    }
  });

  it('only hub-read.ts and chain-read.ts may use the raw RPC sender', () => {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') && /\bsendJsonRpc\b/.test(fs.readFileSync(full, 'utf8'))) users.push(rel(full));
      }
    };
    walk(SRC);
    expect(users.sort()).toEqual(['judge/chain-read.ts', 'judge/hub-read.ts', 'judge/rpc-transport.ts']);
  });

  it('every Inside route is a GET', () => {
    const routes = insideRoutes.routes.map((r) => `${r.method} ${r.path}`);
    expect(routes.length).toBeGreaterThanOrEqual(5);
    for (const r of insideRoutes.routes) expect(r.method, `${r.method} ${r.path}`).toBe('GET');
    expect(routes).toEqual(expect.arrayContaining(['GET /summary', 'GET /feed', 'GET /paylines', 'GET /watcher', 'GET /judge-code/:code']));
  });
});

describe('inside view: read-only while running', () => {
  let app: ReturnType<typeof buildApp>;
  let wallets: FakeWallets;
  let code: string;
  beforeEach(() => {
    wallets = freshWorld();
    app = buildApp();
    code = addJudgeCode();
    const w = addWorker();
    const t = addTaskRow();
    const p = addPayment(addAnswer(t, w.id, true), w.id, t);
    addEvent('payment.paid', { workerId: w.id, paymentId: p });
    wallets.channels = [{ pubkey: w.pubkey, local: 5, remote: 5 }, { pubkey: AI_PUBKEY, local: 1, remote: 1 }];
  });

  it('the read-only database door refuses anything that could change a row', () => {
    for (const sql of [
      "UPDATE settings SET value = '1' WHERE key = 'paused'",
      "INSERT INTO settings (key, value) VALUES ('paused', '1')",
      'DELETE FROM events',
      'UPDATE judge_codes SET budget = budget + 1',
      'UPDATE workers SET blocked = 0',
      'DROP TABLE payments',
      'CREATE TABLE x (y)',
    ]) {
      expect(() => roPrepare(sql), sql).toThrow(NotReadOnlySqlError);
    }
    expect(roGet<{ n: number }>('SELECT COUNT(*) AS n FROM workers')).toEqual({ n: 1 });
    expect(roAll('SELECT code FROM judge_codes')).toHaveLength(1);
  });

  it('calling every Inside route changes no row and sends only read methods', async () => {
    const before = databaseSnapshot();
    const paths = ['/summary', '/feed', '/feed?after=0&limit=5', '/paylines', '/watcher', `/judge-code/${code}`, '/judge-code/NOPE'];
    for (const headers of [judgeHeaders(code), adminHeaders(), {}, judgeHeaders('WRONG')]) {
      for (const p of paths) await app.request(`/api/inside${p}`, { headers });
    }
    wallets.hubUp = false;
    for (const p of paths) await app.request(`/api/inside${p}`, { headers: judgeHeaders(code) });

    expect(databaseSnapshot()).toBe(before);
    expect(wallets.calls.length).toBeGreaterThan(5);
    for (const call of wallets.calls) expect(READ_METHODS as readonly string[], `${call.to}: ${call.method}`).toContain(call.method);
    expect(wallets.calls.some((c) => c.to === 'chain')).toBe(false);
  });

  it('there is nothing to POST, PUT, PATCH or DELETE on the Inside view', async () => {
    const before = databaseSnapshot();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const p of ['/summary', '/feed', '/paylines', '/watcher', `/judge-code/${code}`, '/pause', '/pay', '/']) {
        const res = await app.request(`/api/inside${p}`, { method, headers: { ...judgeHeaders(code), ...adminHeaders() }, body: method === 'DELETE' ? undefined : '{}' });
        expect(res.status, `${method} ${p}`).toBe(404);
      }
    }
    expect(databaseSnapshot()).toBe(before);
    expect(wallets.calls).toHaveLength(0);
  });
});

describe('known answers never leave the admin API', () => {
  const MAGIC = 918273645; // a number that appears nowhere else

  it('no non-admin response contains a known answer or says which task is a hidden check', async () => {
    freshWorld();
    const app = buildApp();
    const code = addJudgeCode();
    const w = addWorker({ judge_code: code });
    const hidden = addTaskRow({ kind: 'golden', answer_type: 'number', question: 'How many beans?' }, { answer: MAGIC, use: 'hidden' });
    const test = addTaskRow({ kind: 'test', answer_type: 'number', question: 'How many peas?' }, { answer: MAGIC + 1, use: 'test' });
    const p = addPayment(addAnswer(hidden, w.id, MAGIC), w.id, hidden);
    addEvent('answer.passed', { workerId: w.id, taskId: hidden });
    addEvent('payment.paid', { workerId: w.id, taskId: hidden, paymentId: p });
    addEvent('test.passed', { workerId: w.id, taskId: test });

    // Added through the admin API as well, to cover that path.
    const made = await app.request('/api/admin/tasks', {
      method: 'POST', headers: adminHeaders(),
      body: JSON.stringify({ kind: 'golden', question: 'How many lentils?', answerType: 'number', knownAnswer: MAGIC + 2 }),
    });
    expect(made.status).toBe(201);
    const madeId = ((await made.json()) as { task: { id: string } }).task.id;

    // The admin does see them.
    const adminText = await (await app.request('/api/admin/tasks', { headers: adminHeaders() })).text();
    expect(adminText).toContain(String(MAGIC));
    expect(adminText).toContain(String(MAGIC + 2));

    const nonAdmin: [string, Record<string, string>][] = [
      ['/api/health', {}],
      ['/api/config', {}],
      ['/api/inside/summary', judgeHeaders(code)],
      ['/api/inside/feed', judgeHeaders(code)],
      ['/api/inside/feed?after=0&limit=200', judgeHeaders(code)],
      ['/api/inside/paylines', judgeHeaders(code)],
      ['/api/inside/watcher', judgeHeaders(code)],
      [`/api/inside/judge-code/${code}`, {}],
      // The admin routes without the password (a judge code is not enough).
      ['/api/admin/tasks', judgeHeaders(code)],
      ['/api/admin/tasks?kind=golden', {}],
      ['/api/admin/flags', judgeHeaders(code)],
    ];
    for (const [url, headers] of nonAdmin) {
      const text = await (await app.request(url, { headers })).text();
      for (const secret of [String(MAGIC), String(MAGIC + 1), String(MAGIC + 2), 'knownAnswer', 'known_answer', 'golden', hidden, test, madeId]) {
        expect(text, `${url} must not contain ${secret}`).not.toContain(secret);
      }
    }
    // And the events the admin routes wrote carry no answer and no task id.
    const events = getDb().prepare("SELECT type, task_id, data FROM events WHERE type LIKE 'admin.%'").all();
    expect(events).toEqual([{ type: 'admin.task_added', task_id: null, data: null }]);
  });
});
