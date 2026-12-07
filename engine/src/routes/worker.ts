// Worker routes, mounted at /api/worker. Thin on purpose: each handler finds out who is calling,
// reads the body, and hands over to ../accounts. All rules live there and in ../checks.
import { Hono } from 'hono';
import type { ChallengeRes, PaymentsRes } from '../contract.ts';
import { readJsonObject } from '../accounts/http.ts';
import { createChallenge, register } from '../accounts/login.ts';
import { listTasks, startTask, submitAnswer } from '../accounts/tasks.ts';
import { getTest, submitTest } from '../accounts/test-task.ts';
import { paymentViewsForWorker, workerView } from '../accounts/views.ts';
import { requireWorker } from '../session.ts';

export const workerRoutes = new Hono();

// ---- login (no session yet) ----
workerRoutes.post('/challenge', async (c) => {
  const body = await readJsonObject(c);
  return c.json<ChallengeRes>({ nonce: createChallenge(body.pubkey) });
});

workerRoutes.post('/register', async (c) => c.json(await register(c, await readJsonObject(c))));

// ---- everything below needs `Authorization: Bearer <token>` ----
workerRoutes.get('/me', (c) => c.json(workerView(requireWorker(c))));

workerRoutes.get('/test', (c) => c.json(getTest(requireWorker(c))));
workerRoutes.post('/test', async (c) => {
  const w = requireWorker(c);
  return c.json(submitTest(w, await readJsonObject(c)));
});

workerRoutes.get('/tasks', (c) => c.json(listTasks(requireWorker(c))));
workerRoutes.post('/tasks/:id/start', (c) => c.json(startTask(requireWorker(c), c.req.param('id'))));
workerRoutes.post('/tasks/:id/answer', async (c) => {
  const w = requireWorker(c);
  return c.json(submitAnswer(w, c.req.param('id'), await readJsonObject(c)));
});

workerRoutes.get('/payments', (c) => c.json<PaymentsRes>({ payments: paymentViewsForWorker(requireWorker(c).id) }));
