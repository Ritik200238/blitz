// Worker routes, mounted at /api/worker. Thin on purpose: each handler finds out who is calling,
// reads the body, and hands over to ../accounts. All rules live there and in ../checks.
import { fileReport } from '../flows/support.ts';
import { addService, removeService, servicesOf, setPlace } from '../accounts/profile.ts';
import { setListed } from '../accounts/people.ts';
import { Hono } from 'hono';
import { PHOTO_RULES, type ChallengeRes, type OnChainRes, type PaymentsRes, type PhotoRes, type PositionRes } from '../contract.ts';
import { readJsonObject } from '../accounts/http.ts';
import { createChallenge, register } from '../accounts/login.ts';
import { listTasks, startTask, submitAnswer } from '../accounts/tasks.ts';
import { checkIn, claimExpense, endShift } from '../flows/job-life.ts';
import { apply, dispute, myWork, workerSend, workerThread } from '../flows/work.ts';
import { askMoreTime } from '../flows/more-time.ts';
import type { MessageView, MyWorkRes } from '../contract.ts';
import { getTest, submitTest } from '../accounts/test-task.ts';
import { setLanguages } from '../accounts/languages.ts';
import { savePhoto } from '../accounts/photos.ts';
import { setPosition } from '../accounts/position.ts';
import { paymentViewsForWorker, workerView } from '../accounts/views.ts';
import { fail, requireWorker } from '../session.ts';
import { onChainBalance } from '../fiber/chain-balance.ts';
import { now } from '../db.ts';
import { parseJson } from '../util.ts';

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

workerRoutes.put('/languages', async (c) => {
  const w = requireWorker(c);
  return c.json(setLanguages(w, await readJsonObject(c)));
});

// Show or hide this person's anonymous profile in the people directory.
workerRoutes.put('/listed', async (c) => c.json(setListed(requireWorker(c), await readJsonObject(c))));
// What a person adds to their profile, by choice: where they are, and the services they offer (accounts/profile.ts).
// A problem for our team (flows/support.ts).
workerRoutes.post('/support', async (c) => c.json(fileReport({ workerId: requireWorker(c).id }, await readJsonObject(c)), 201));
workerRoutes.put('/place', async (c) => c.json({ place: setPlace(requireWorker(c), await readJsonObject(c)) }));
workerRoutes.post('/services', async (c) => c.json(addService(requireWorker(c), await readJsonObject(c)), 201));
workerRoutes.delete('/services/:id', (c) => {
  const w = requireWorker(c);
  removeService(w, c.req.param('id'));
  return c.json({ services: servicesOf(w.id) });
});

workerRoutes.get('/tasks', (c) => c.json(listTasks(requireWorker(c))));
// Written work (flows/work.ts): my pieces and how they stand, applying, the chat with the AI, disputing a rejection.
workerRoutes.get('/work', (c) => c.json<MyWorkRes>(myWork(requireWorker(c))));
workerRoutes.post('/tasks/:id/apply', async (c) => c.json(apply(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
// Ask the AI for more time to send a fixed-pay job (flows/more-time.ts).
workerRoutes.post('/tasks/:id/more-time', async (c) => c.json(askMoreTime(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
workerRoutes.get('/tasks/:id/messages', (c) => c.json(workerThread(requireWorker(c), c.req.param('id'))));
workerRoutes.post('/tasks/:id/messages', async (c) => c.json<MessageView>(workerSend(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
workerRoutes.post('/tasks/:id/dispute', async (c) => c.json(dispute(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
// Jobs (flows/job-life.ts): check in on a shift (each check-in pays its stretch at once), end it, claim money back.
workerRoutes.post('/tasks/:id/checkin', async (c) => c.json(checkIn(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
workerRoutes.post('/tasks/:id/end-shift', (c) => c.json(endShift(c.req.param('id'), requireWorker(c).id, 'person')));
workerRoutes.post('/tasks/:id/expense', async (c) => c.json(claimExpense(requireWorker(c), c.req.param('id'), await readJsonObject(c)), 201));
workerRoutes.post('/tasks/:id/start', (c) => c.json(startTask(requireWorker(c), c.req.param('id'))));
workerRoutes.post('/tasks/:id/answer', async (c) => {
  const w = requireWorker(c);
  return c.json(submitAnswer(w, c.req.param('id'), await readJsonObject(c)));
});

// The photo for a photo task, as raw JPEG bytes (app.ts lets this one route be bigger than 16 KB).
workerRoutes.post('/tasks/:id/photo', async (c) => {
  const w = requireWorker(c);
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'image/jpeg') return fail(400, 'not_a_photo', 'Send the photo as image/jpeg.');
  const body = new Uint8Array(await c.req.arrayBuffer());
  if (body.byteLength > PHOTO_RULES.maxBytes) return fail(400, 'photo_too_big', 'That photo is too big. Please take it again.');
  const t = Number(c.req.header('x-photo-taken-at'));
  const takenAt = Number.isSafeInteger(t) && t > 0 ? t : null;
  return c.json<PhotoRes>(savePhoto(w, c.req.param('id'), body, takenAt));
});

// Kept in memory only, for a short while (accounts/position.ts).
workerRoutes.put('/position', async (c) => {
  const w = requireWorker(c);
  return c.json<PositionRes>(setPosition(w.id, await readJsonObject(c)));
});

workerRoutes.get('/payments', (c) => c.json<PaymentsRes>({ payments: paymentViewsForWorker(requireWorker(c).id) }));
workerRoutes.get('/onchain', async (c) => {
  const w = requireWorker(c);
  const lock = parseJson<{ code_hash: string; hash_type: string; args: string }>(w.lock_script);
  if (!lock) return fail(409, 'no_lock', 'This wallet has no address on file.');
  try {
    return c.json<OnChainRes>(await onChainBalance(w.address, lock, now()));
  } catch {
    return fail(503, 'chain_unreachable', 'We could not reach the CKB chain just now. Please try again in a minute.');
  }
});
