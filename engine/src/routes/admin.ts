// The admin API, mounted at /api/admin. Only our team: every route needs the admin password
// (config.ADMIN_PASSWORD) as a Bearer token. A judge code is never enough here.
// The work is in engine/src/judge/: tasks.ts, codes.ts, flags.ts, budget.ts.
import { Hono, type Context } from 'hono';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, isPaused, requireAdmin } from '../session.ts';
import { adminBudget } from '../judge/budget.ts';
import { createJudgeCode, listJudgeCodes, removeJudgeCode, setJudgeBudget } from '../judge/codes.ts';
import { blockWorker, countFlagged, listFlagged, unblockWorker } from '../judge/flags.ts';
import type {
  AdminAddTaskRes, AdminBudgetRes, AdminCancelTaskRes, AdminCreateCodeRes, AdminFlagsRes, AdminJudgeCodesRes,
  AdminStatusRes, AdminTasksRes, AdminWorkerRes,
} from '../judge/judge-api.ts';
import { addTask, cancelTask, listTasks } from '../judge/tasks.ts';

export const adminRoutes = new Hono();

// The lock on the door: runs before every route below, so a route added later cannot forget it.
adminRoutes.use('*', async (c, next) => {
  requireAdmin(c);
  await next();
});

/** The request body as a JSON object. A missing body counts as {} (pause, resume and unblock need none). */
async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail(400, 'bad_json', 'The request is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return fail(400, 'bad_json', 'Send a JSON object.');
  return parsed as Record<string, unknown>;
}

function status(): AdminStatusRes {
  const db = getDb();
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return {
    paused: isPaused(),
    workers: n('SELECT COUNT(*) AS n FROM workers'),
    openTasks: n("SELECT COUNT(*) AS n FROM tasks WHERE state = 'open'"),
    flagged: countFlagged(),
    judgeCodes: n('SELECT COUNT(*) AS n FROM judge_codes'),
  };
}

function setPaused(paused: boolean): AdminStatusRes {
  const was = isPaused();
  getDb()
    .prepare("INSERT INTO settings (key, value) VALUES ('paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(paused ? '1' : '0');
  if (was !== paused) logEvent(paused ? 'admin.paused' : 'admin.resumed');
  return status();
}

// ---- status and the pause switch ----
adminRoutes.get('/status', (c) => c.json(status()));
adminRoutes.post('/pause', (c) => c.json(setPaused(true)));
adminRoutes.post('/resume', (c) => c.json(setPaused(false)));

// ---- tasks ----
adminRoutes.get('/tasks', (c) => {
  const limitRaw = c.req.query('limit');
  const limit = limitRaw && /^\d{1,4}$/.test(limitRaw) ? Math.min(1000, Math.max(1, Number(limitRaw))) : 300;
  return c.json<AdminTasksRes>(listTasks(c.req.query('kind'), c.req.query('state'), limit));
});
adminRoutes.post('/tasks', async (c) => c.json<AdminAddTaskRes>({ task: addTask(await jsonBody(c)) }, 201));
adminRoutes.post('/tasks/:id/cancel', (c) => c.json<AdminCancelTaskRes>({ task: cancelTask(c.req.param('id')) }));

// ---- judge codes ----
adminRoutes.get('/judge-codes', (c) => c.json<AdminJudgeCodesRes>({ codes: listJudgeCodes() }));
adminRoutes.post('/judge-codes', async (c) => {
  const code = createJudgeCode(await jsonBody(c));
  // A path, not a full address: the admin page puts its own site address in front.
  return c.json<AdminCreateCodeRes>({ code, link: `/judge?code=${encodeURIComponent(code.code)}` }, 201);
});
adminRoutes.post('/judge-codes/:code/budget', async (c) => {
  const body = await jsonBody(c);
  return c.json({ code: setJudgeBudget(c.req.param('code'), body.budgetCkb) });
});
adminRoutes.delete('/judge-codes/:code', (c) => {
  removeJudgeCode(c.req.param('code'));
  return c.json({ ok: true });
});

// ---- flags ----
adminRoutes.get('/flags', (c) => c.json<AdminFlagsRes>({ workers: listFlagged() }));
adminRoutes.post('/workers/:id/block', async (c) => {
  const body = await jsonBody(c);
  return c.json<AdminWorkerRes>({ worker: blockWorker(c.req.param('id'), body.reason) });
});
adminRoutes.post('/workers/:id/unblock', async (c) => {
  const body = await jsonBody(c);
  if (body.freshStart !== undefined && typeof body.freshStart !== 'boolean') return fail(422, 'bad_fresh_start', 'freshStart must be true or false.');
  return c.json<AdminWorkerRes>({ worker: unblockWorker(c.req.param('id'), body.freshStart !== false) });
});

// ---- budget (read-only) ----
adminRoutes.get('/budget', async (c) => c.json<AdminBudgetRes>(await adminBudget(now())));
