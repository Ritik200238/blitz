// "Ask a human" in one call, L402 style (HTTP 402 = "here is the price, pay to get it").
//
//   POST   /api/ask            ask a question                      -> 202 { taskId, price, workers }
//                              with dryRun: true                   -> 200 what it would cost; nothing is asked
//   GET    /api/ask/:id        where it stands                     -> 202 waiting | 402 offers | 200 settled | 410 expired | 422 no_agreement
//   POST   /api/ask/:id/paid   proof of payment for the offers     -> 200 settled (or the same answer GET would give)
//   DELETE /api/ask/:id        take back a question nobody started -> 200 { status: 'cancelled' }
//   GET    /api/ask/:id/photo/:receiptId   a paid answer's photo   -> 200 image/jpeg
//
// Written tasks (answerType text, prepaid keys, only where TEXT_TASKS=on; flows/work.ts):
//   GET    /api/ask/:id/work                       the pieces written so far and the applications
//   POST   /api/ask/:id/review                     approve (pays now) | redo (once, with a note) | reject (with a note)
//   GET    /api/ask/:id/work/:submissionId/photo   the photo sent with a piece, to review it before paying
//   POST   /api/ask/:id/applications/:appId        accept (they may start) | standby | decline | remove
//   GET    /api/ask/:id/messages?person=p_...      the chat with one person
//   POST   /api/ask/:id/messages                   { person, text }
//
// Every call needs `Authorization: Bearer <api key>`, and a task is only visible to the AI that asked it.
// The answer itself never passes through here: it travels locked inside each offer and only the
// payment's secret opens it (docs/ARCHITECTURE.md, "How money moves").
import { checkRepeat, startSeries, stopSeries, takeRepeat } from '../flows/repeat.ts';
import { photosZip, pickPhoto } from '../flows/job-photos.ts';
import { decideMoreTime } from '../flows/more-time.ts';
import { myQuestions } from '../flows/my-questions.ts';
import { rateAnswer } from '../accounts/people.ts';
import { shareReport, unshareReport } from '../flows/report-link.ts';
import { mediaForAsker } from '../flows/media.ts';
import { config } from '../config.ts';
import { tipAnswer } from '../flows/tips.ts';
import { cancelJob, cancelQuote, decideClaim, editJob, endShift, setPaused } from '../flows/job-life.ts';
import { aiSend, aiThread, decideApplication, jobPhotoBySha, review, workerOfHandle, workOf, workPhoto } from '../flows/work.ts';
import type { ApplicationView, CancelQuote, MessageView, WorkRes, WorkSubmissionView } from '../contract.ts';
import type { TipRes } from '../contract.ts';
import type { InboxRes, MyQuestionsRes } from '../contract.ts';
import { inboxOf } from '../flows/inbox.ts';
import { Hono } from 'hono';
import { getDb } from '../db.ts';
import type { Context } from 'hono';
import type { AskEstimate, AskPaidRes, AskPreviewRes, AskRes, AskStatusRes } from '../contract.ts';
import { askPhoto, askStatus, cancelAsk, createAsk, expireOverdueAsks, parseAskReq, previewAsk, parsePaidReq, recordProofs, type AskStatus } from '../flows/ask.ts';
import { fail, isPaused, requireAiClient } from '../session.ts';
import { PAY } from '../coin.ts';
import { isPrepaid } from '../flows/prepaid.ts';
import { cachedAskEstimate, isAnswerTypeParam } from '../flows/estimate.ts';

export const askRoutes = new Hono();

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
}

function sendStatus(c: Context, status: AskStatus) {
  // L402: the 402 carries the invoice in a header as well, so generic 402-aware clients can find it.
  // (No macaroon: the API key already says who is asking.)
  if (status.http === 402 && status.invoice) c.header('WWW-Authenticate', `L402 invoice="${status.invoice}"`);
  return c.json<AskStatusRes>(status.body, status.http);
}

askRoutes.post('/', async (c) => {
  const client = requireAiClient(c);
  if (isPaused()) fail(503, 'paused', 'New questions are paused for a moment. Try again soon.');
  // A prepaid key pays from its balance, which is in the pay coin: it never pays in another, so a coin it leaves out
  // is the pay coin. A key that pays from its own Fiber node must say its coin (left out: CKB, as before coins).
  const sent = await jsonBody(c);
  // repeat (flows/repeat.ts) is not part of one run: taken out here, and the rest posted again at each run.
  const { body: once, repeat } = takeRepeat(sent);
  const body = isPrepaid(client.id) && once !== null && typeof once === 'object' && !Array.isArray(once) && !('coin' in once) ? { ...once, coin: PAY.id } : once;
  const input = parseAskReq(body);
  if (repeat) checkRepeat(input, repeat);
  // A preview asks nobody and costs nothing.
  if (input.dryRun) return c.json<AskPreviewRes>(previewAsk(input, client.is_demo === 1, client.id), 200);
  expireOverdueAsks();
  const res = createAsk(client.id, input);
  if (client.key_id && !res.repeat) getDb().prepare('UPDATE tasks SET key_id = ? WHERE id = ?').run(client.key_id, res.taskId);
  if (repeat && !res.repeat) startSeries(client.id, res, repeat, body, client.key_id ?? null);
  // seriesId: the repeating series started (or, on a replay, already started) with this run.
  const series = repeat ? (getDb().prepare('SELECT series_id FROM tasks WHERE id = ?').get(res.taskId) as { series_id: string | null } | undefined)?.series_id : null;
  return c.json<AskRes>(series ? { ...res, seriesId: series } : res, 202);
});

// Public: no key needed. Counts and times only, nothing about any one person or question.
// This key's own questions, newest first.
askRoutes.get('/', (c) => {
  const client = requireAiClient(c);
  expireOverdueAsks();
  return c.json<MyQuestionsRes>({ questions: myQuestions(client.id) });
});

// What needs this key now: work to review, applications, claims and chats waiting on it, and a low balance.
askRoutes.get('/inbox', (c) => c.json<InboxRes>(inboxOf(requireAiClient(c).id)));

askRoutes.get('/estimate', (c) => {
  const type = c.req.query('type');
  if (type !== undefined && !isAnswerTypeParam(type)) return fail(400, 'bad_type', 'type must be yes_no, choice or number.');
  return c.json<AskEstimate>(cachedAskEstimate(type ?? null));
});

askRoutes.get('/:id', (c) => {
  const client = requireAiClient(c);
  expireOverdueAsks();
  const status = askStatus(c.req.param('id'), client.id);
  if (!status) return fail(404, 'not_found', 'No such question.');
  return sendStatus(c, status);
});

askRoutes.get('/:id/photo/:receiptId', (c) => {
  const client = requireAiClient(c);
  const r = askPhoto(c.req.param('id'), c.req.param('receiptId'), client.id);
  if (r === null) return fail(404, 'not_found', 'No photo for that answer.');
  if (r === 'not_paid') return fail(402, 'not_paid', 'Pay for this answer first; its photo unlocks with the payment.');
  if (r === 'gone') return fail(410, 'photo_deleted', 'This photo was deleted: we keep photos for a few days after they are paid.');
  return new Response(new Uint8Array(r.bytes), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'x-photo-sha256': r.sha256, 'cache-control': 'private, no-store' },
  });
});

askRoutes.post('/:id/paid', async (c) => {
  const client = requireAiClient(c);
  const proofs = parsePaidReq(await jsonBody(c));
  const status = recordProofs(c.req.param('id'), client.id, proofs);
  if (!status) return fail(404, 'not_found', 'No such question.');
  if (status.body.status === 'settled') return c.json<AskPaidRes>(status.body, 200);
  // Some offers are still unpaid (or the task ended another way): say exactly where it stands.
  return sendStatus(c, status);
});

// Tip the person behind one paid answer of this question (prepaid keys).
askRoutes.post('/:id/tip', async (c) => {
  const client = requireAiClient(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (typeof body !== 'object' || body === null) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return c.json<TipRes>(tipAnswer(client.id, c.req.param('id'), body as Record<string, unknown>), 201);
});

async function objectBody(c: Context): Promise<Record<string, unknown>> {
  const body = await jsonBody(c);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return body as Record<string, unknown>;
}

// ---- written work ----
askRoutes.get('/:id/work', (c) => c.json<WorkRes>(workOf(requireAiClient(c).id, c.req.param('id'))));
askRoutes.post('/:id/review', async (c) => {
  const client = requireAiClient(c);
  return c.json<WorkSubmissionView>(review(client.id, c.req.param('id'), await objectBody(c)));
});
askRoutes.get('/:id/work/:submissionId/photo', (c) => {
  const r = workPhoto(requireAiClient(c).id, c.req.param('id'), c.req.param('submissionId'));
  if (r === null) return fail(404, 'not_found', 'No photo for that piece.');
  if (r === 'gone') return fail(410, 'photo_deleted', 'This photo was deleted.');
  return new Response(new Uint8Array(r.bytes), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'x-photo-sha256': r.sha256, 'cache-control': 'private, no-store' },
  });
});
// Any photo a person sent on a job (proof, check-in, receipt), by the SHA-256 the work view lists.
askRoutes.get('/:id/photos/:sha', (c) => {
  const r = jobPhotoBySha(requireAiClient(c).id, c.req.param('id'), c.req.param('sha'));
  if (r === null) return fail(404, 'not_found', 'No such photo on this job.');
  if (r === 'gone') return fail(410, 'photo_deleted', 'This photo was deleted.');
  return new Response(new Uint8Array(r.bytes), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'x-photo-sha256': r.sha256, 'cache-control': 'private, no-store' },
  });
});
// Stop a repeating job (any of its runs): runs already posted carry on.
askRoutes.delete('/:id/repeat', (c) => c.json(stopSeries(requireAiClient(c).id, c.req.param('id'))));
// Keep or drop a job's photo (the AI's own sorting), and every photo as one zip (flows/job-photos.ts).
askRoutes.put('/:id/photos/:sha/pick', async (c) => {
  const client = requireAiClient(c);
  return c.json(pickPhoto(client.id, c.req.param('id'), c.req.param('sha'), await objectBody(c)));
});
askRoutes.get('/:id/photos.zip', (c) => {
  const client = requireAiClient(c);
  const only = c.req.query('only') ?? 'all';
  if (only !== 'kept' && only !== 'all') return fail(400, 'bad_only', 'only must be "kept" or "all".');
  const r = photosZip(client.id, c.req.param('id'), only, Number(c.req.query('page') ?? 1));
  return new Response(new Uint8Array(r.zip.buffer as ArrayBuffer, r.zip.byteOffset, r.zip.byteLength), {
    status: 200,
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="blitz-${c.req.param('id').replace(/[^A-Za-z0-9_-]/g, '')}-photos.zip"`,
      'cache-control': 'private, no-store',
      'x-blitz-photos': String(r.count),
      'x-blitz-photos-deleted': String(r.gone),
      'x-blitz-more': r.more ? 'true' : 'false',
    },
  });
});
askRoutes.post('/:id/applications/:appId', async (c) => {
  const client = requireAiClient(c);
  return c.json<ApplicationView>(decideApplication(client.id, c.req.param('id'), c.req.param('appId'), await objectBody(c)));
});
// ---- jobs (flows/job-life.ts) ----
// Pause/resume (nobody new starts while paused), change what may change, cancel with a quote first.
askRoutes.patch('/:id', async (c) => {
  const client = requireAiClient(c);
  const body = await objectBody(c);
  if (body.paused !== undefined) {
    if (typeof body.paused !== 'boolean' || Object.keys(body).length !== 1) return fail(400, 'bad_request', 'Send { paused: true|false } on its own.');
    return c.json(setPaused(client.id, c.req.param('id'), body.paused));
  }
  return c.json(editJob(client.id, c.req.param('id'), body));
});
askRoutes.post('/:id/cancel', async (c) => {
  const client = requireAiClient(c);
  const body = await objectBody(c);
  if (body.preview === true) return c.json<CancelQuote>(cancelQuote(client.id, c.req.param('id')));
  return c.json(cancelJob(client.id, c.req.param('id'), body.confirmationToken));
});
askRoutes.post('/:id/claims/:claimId', async (c) => {
  const client = requireAiClient(c);
  return c.json(decideClaim(client.id, c.req.param('id'), c.req.param('claimId'), await objectBody(c)));
});
askRoutes.post('/:id/more-time/:askId', async (c) => {
  const client = requireAiClient(c);
  return c.json(decideMoreTime(client.id, c.req.param('id'), c.req.param('askId'), await objectBody(c)));
});
askRoutes.post('/:id/end-shift', async (c) => {
  const client = requireAiClient(c);
  const body = await objectBody(c);
  const job = getDb().prepare('SELECT ai_client_id FROM tasks WHERE id = ?').get(c.req.param('id')) as { ai_client_id: string | null } | undefined;
  if (!job || job.ai_client_id !== client.id) return fail(404, 'not_found', 'No such job.');
  return c.json(endShift(c.req.param('id'), workerOfHandle(body.person), 'ai'));
});
askRoutes.get('/:id/messages', (c) => c.json(aiThread(requireAiClient(c).id, c.req.param('id'), c.req.query('person'))));
askRoutes.post('/:id/messages', async (c) => {
  const client = requireAiClient(c);
  return c.json<MessageView>(aiSend(client.id, c.req.param('id'), await objectBody(c)), 201);
});

// Rate one paid answer of this question, 1-5 stars, once.
askRoutes.post('/:id/rate', async (c) => {
  const client = requireAiClient(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return fail(400, 'bad_json', 'The request body must be JSON.');
  }
  if (typeof body !== 'object' || body === null) return fail(400, 'bad_json', 'The request body must be a JSON object.');
  return c.json(rateAnswer(client.id, c.req.param('id'), body as Record<string, unknown>));
});

// A results page to send to others (flows/report-link.ts), and the recording sent with a piece of work.
askRoutes.post('/:id/share', (c) => c.json(shareReport(requireAiClient(c).id, c.req.param('id'), config.SITE_URL), 201));
askRoutes.delete('/:id/share', (c) => c.json(unshareReport(requireAiClient(c).id, c.req.param('id'))));
askRoutes.get('/:id/media/:mediaId', (c) => {
  const m = mediaForAsker(requireAiClient(c).id, c.req.param('id'), c.req.param('mediaId'));
  if (!m) return fail(404, 'not_found', 'No such recording, or it was deleted.');
  return new Response(new Uint8Array(m.bytes), { status: 200, headers: { 'content-type': m.mime, 'cache-control': 'private, no-store' } });
});

askRoutes.delete('/:id', (c) => {
  const client = requireAiClient(c);
  const result = cancelAsk(c.req.param('id'), client.id);
  if (result === null) return fail(404, 'not_found', 'No such question.');
  if (result === 'too_late') return fail(409, 'too_late', 'Someone already started on this question, so it cannot be taken back.');
  return c.json({ status: 'cancelled' as const }, 200);
});
