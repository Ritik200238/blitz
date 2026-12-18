// The admin API, mounted at /api/admin. Only our team: every route needs the admin password
// (config.ADMIN_PASSWORD) as a Bearer token. A judge code is never enough here.
// The work is in engine/src/judge/: tasks.ts, codes.ts, flags.ts, budget.ts.
import { closeReport, openReports } from '../flows/support.ts';
import { decideReported, reportedTasks } from '../flows/reports.ts';
import { hideProfile } from '../accounts/public-profile.ts';
import { decideDispute, disputes } from '../flows/work.ts';
import { Hono, type Context } from 'hono';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { stuckRefunds } from '../flows/refund.ts';
import { fail, isPaused, requireAdmin } from '../session.ts';
import { adminBudget } from '../judge/budget.ts';
import { createJudgeCode, listJudgeCodes, removeJudgeCode, setJudgeBudget } from '../judge/codes.ts';
import { blockWorker, countFlagged, listFlagged, unblockWorker } from '../judge/flags.ts';
import type {
  AdminAddTaskRes, AdminBudgetRes, AdminCancelTaskRes, AdminCreateCodeRes, AdminFlagsRes, AdminJudgeCodesRes,
  AdminStatusRes, AdminTasksRes, AdminWorkerRes,
} from '../judge/judge-api.ts';
import { addTask, cancelTask, listTasks } from '../judge/tasks.ts';
import { deletePhotoByTeam } from '../accounts/photos.ts';
import { Refusal, retryFailedPayment } from '../flows/payout.ts';
import { createAiClient, listAiClients } from '../flows/ask.ts';
import { grantBalance, isPrepaid, prepaidBalance, setPrepaid } from '../flows/prepaid.ts';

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
    refundsStuck: stuckRefunds(),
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
// Disputed rejections of written work (flows/work.ts): read both sides, then pay or keep the rejection.
adminRoutes.get('/disputes', (c) => c.json({ disputes: disputes() }));
adminRoutes.post('/profiles/:id/hide', (c) => c.json(hideProfile(c.req.param('id'))));
adminRoutes.get('/reported', (c) => c.json({ tasks: reportedTasks() }));
adminRoutes.post('/reported/:id/remove', (c) => c.json(decideReported(c.req.param('id'), 'remove')));
adminRoutes.post('/reported/:id/restore', (c) => c.json(decideReported(c.req.param('id'), 'restore')));
adminRoutes.get('/support', (c) => c.json({ reports: openReports() }));
adminRoutes.post('/support/:id/close', (c) => c.json(closeReport(c.req.param('id'))));
adminRoutes.post('/disputes/:answerId', async (c) => c.json(decideDispute(c.req.param('answerId'), await jsonBody(c))));
adminRoutes.post('/pause', (c) => c.json(setPaused(true)));
adminRoutes.post('/resume', (c) => c.json(setPaused(false)));

// ---- tasks ----
adminRoutes.get('/tasks', (c) => {
  const limitRaw = c.req.query('limit');
  const limit = limitRaw && /^\d{1,4}$/.test(limitRaw) ? Math.min(1000, Math.max(1, Number(limitRaw))) : 300;
  return c.json<AdminTasksRes>(listTasks(c.req.query('kind'), c.req.query('state'), limit));
});
adminRoutes.post('/tasks', async (c) => c.json<AdminAddTaskRes>({ task: addTask(await jsonBody(c)) }, 201));
// Photos people sent with photo tasks: our team can look at recent ones and delete one (a face, a number
// plate, the inside of a home). The answer and its pay stay as they are.
adminRoutes.get('/photos', (c) => {
  const rows = getDb()
    .prepare(
      `SELECT ph.id, ph.task_id, ph.worker_id, ph.answer_id, ph.sha256, ph.bytes, ph.width, ph.height, ph.created_at, ph.deleted_at, ph.delete_reason,
              t.question
       FROM photos ph JOIN tasks t ON t.id = ph.task_id ORDER BY ph.created_at DESC LIMIT 100`,
    )
    .all();
  return c.json({ photos: rows });
});
adminRoutes.get('/photos/:id', (c) => {
  const r = getDb().prepare('SELECT data FROM photos WHERE id = ? AND data IS NOT NULL').get(c.req.param('id')) as { data: Buffer } | undefined;
  if (!r) return fail(404, 'not_found', 'No such photo, or it was deleted.');
  return new Response(new Uint8Array(r.data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' } });
});
adminRoutes.post('/photos/:id/delete', (c) => {
  if (!deletePhotoByTeam(c.req.param('id'))) return fail(404, 'not_found', 'No such photo, or it was already deleted.');
  return c.json({ deleted: true });
});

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
  return c.json({ code: setJudgeBudget(c.req.param('code'), body.budgetCoins) });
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

/**
 * Marks a worker as our demo worker (ops/demo-worker.mjs): labelled "demo" everywhere, no test task
 * (it is our program), and from then on it is shown only AI questions. Safe to call again.
 */
adminRoutes.post('/workers/:id/demo', (c) => {
  const id = c.req.param('id');
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM workers WHERE id = ?').get(id)) return fail(404, 'no_worker', 'No such worker.');
  const changed = db.prepare("UPDATE workers SET is_demo = 1, test_state = 'passed' WHERE id = ? AND (is_demo = 0 OR test_state != 'passed')").run(id);
  if (changed.changes > 0) logEvent('worker.marked_demo', { workerId: id });
  const w = db.prepare('SELECT id, is_demo, test_state FROM workers WHERE id = ?').get(id) as { id: string; is_demo: number; test_state: string };
  return c.json({ worker: { id: w.id, isDemo: w.is_demo === 1, testState: w.test_state } });
});

// ---- AI keys ----
// A key is made with its way of paying: its own Fiber node (default), or prepaid from a balance.
adminRoutes.get('/ai-clients', (c) =>
  c.json({ clients: listAiClients().map((k) => ({ ...k, prepaid: isPrepaid(k.id), ...(isPrepaid(k.id) ? prepaidBalance(k.id) : {}) })) }),
);
adminRoutes.post('/ai-clients', async (c) => {
  const body = (await jsonBody(c)) as { name?: unknown; prepaid?: unknown };
  if (typeof body.name !== 'string') return fail(422, 'bad_name', 'Send { name, prepaid }.');
  let made: { id: string; apiKey: string };
  try {
    made = createAiClient(body.name);
  } catch (error) {
    return fail(422, 'bad_name', error instanceof Error ? error.message : 'Bad name.');
  }
  if (body.prepaid === true) setPrepaid(made.id, true);
  // The key is shown this once and never stored, only its hash.
  return c.json({ id: made.id, apiKey: made.apiKey, prepaid: body.prepaid === true }, 201);
});
adminRoutes.post('/ai-clients/:id/prepaid', async (c) => {
  const body = (await jsonBody(c)) as { on?: unknown };
  if (typeof body.on !== 'boolean') return fail(422, 'bad_request', 'Send { on: true } or { on: false }.');
  setPrepaid(c.req.param('id'), body.on);
  return c.json({ id: c.req.param('id'), prepaid: body.on });
});
adminRoutes.post('/ai-clients/:id/grant', async (c) => {
  const body = (await jsonBody(c)) as { amount?: unknown; note?: unknown };
  if (typeof body.amount !== 'number') return fail(422, 'bad_amount', 'Send { amount } in whole coins.');
  const note = typeof body.note === 'string' ? body.note.slice(0, 200) : null;
  return c.json(grantBalance(c.req.param('id'), body.amount, note));
});

// ---- payments ----
adminRoutes.post('/payments/:id/retry', (c) => {
  try {
    const p = retryFailedPayment(c.req.param('id'));
    return c.json({ payment: { id: p.id, state: p.state, attempts: p.attempts } });
  } catch (e) {
    if (e instanceof Refusal) return fail(e.status, e.error, e.message);
    throw e;
  }
});

// ---- budget (read-only) ----
adminRoutes.get('/budget', async (c) => c.json<AdminBudgetRes>(await adminBudget(now())));
