// The demo AI program: a small HTTP service that owns one wallet connection and one spending limit.
//
//   POST /ask            ask a question; waits for the result          -> 200 { taskId, state: 'done', timeline, result }
//   POST /ask?wait=0     ask; answer as soon as the question is posted  -> 202 { taskId, state: 'running', timeline, result: null }
//   GET  /ask/:taskId    the live timeline and, when finished, the result
//   GET  /status         spending limit used / left, money in the pay line
//   GET  /health
//
// This program can move money, so it is careful about who may call it:
//  - it listens on 127.0.0.1 only;
//  - it refuses anything a web page could send. A page in a browser on the same machine can reach
//    127.0.0.1, so requests must carry a header browsers cannot add without permission
//    (`x-blitz-ai: 1`), must not carry an Origin header, and must name 127.0.0.1/localhost as Host;
//  - if AI_SERVICE_TOKEN is set, callers must also send it as a Bearer token.
// The web reaches it only through the Blitz server's /api/be-the-ai, which checks a judge code first.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AskHuman } from '../index.ts';
import type { AskQuestion, AskResult, Step } from '../client/types.ts';
import { JobStore, viewOf, type Job } from './jobs.ts';

export interface ServiceOptions {
  blitz: AskHuman;
  token?: string;
  /** One line per event, for the operator. Never receives keys or payment secrets. */
  log?: (line: string) => void;
  /** Passed to askHuman (tests shorten the polling). */
  askOptions?: { pollMs?: number; payPollMs?: number; waitTimeoutMs?: number; payTimeoutMs?: number };
}

const MAX_BODY_BYTES = 16 * 1024;

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
  res.end(text);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'too_large');
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'bad_json');
  }
}

/** Picks the question fields out of a request body. askHuman checks their values. */
function toQuestion(body: unknown): AskQuestion {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request');
  const b = body as Record<string, unknown>;
  const q = { question: b.question, answerType: b.answerType, maxPrice: b.maxPrice } as AskQuestion;
  if (b.context !== undefined) q.context = b.context as string;
  if (b.options !== undefined) q.options = b.options as string[];
  if (b.workers !== undefined) q.workers = b.workers as 1 | 3;
  if (b.needConfidence !== undefined) q.needConfidence = b.needConfidence as number;
  if (b.maxBudget !== undefined) q.maxBudget = b.maxBudget as number;
  if (b.idempotencyKey !== undefined) q.idempotencyKey = b.idempotencyKey as string;
  if (b.guess !== undefined) q.guess = b.guess as boolean | number;
  if (b.language !== undefined) q.language = b.language as AskQuestion['language'];
  if (b.purpose !== undefined) q.purpose = b.purpose as AskQuestion['purpose'];
  if (b.deadlineSeconds !== undefined) q.deadlineSeconds = b.deadlineSeconds as number;
  if (b.photo !== undefined) q.photo = b.photo as boolean;
  if (b.near !== undefined) q.near = b.near as AskQuestion['near'];
  return q;
}

export function createService(opts: ServiceOptions): http.Server {
  const { blitz } = opts;
  const log = opts.log ?? (() => undefined);
  const jobs = new JobStore();
  const wantToken = opts.token ? Buffer.from(opts.token) : null;

  function guard(req: http.IncomingMessage): void {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') throw new HttpError(403, 'forbidden');
    if (req.headers.origin !== undefined) throw new HttpError(403, 'forbidden');
    if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    if (req.method === 'POST') {
      if (req.headers['x-blitz-ai'] !== '1') throw new HttpError(403, 'forbidden');
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new HttpError(415, 'json_only');
    }
    if (wantToken) {
      const header = req.headers.authorization ?? '';
      const given = Buffer.from(header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '');
      if (given.length !== wantToken.length || !timingSafeEqual(given, wantToken)) throw new HttpError(401, 'unauthorized');
    }
  }

  /** Starts one ask. Resolves `posted` as soon as the question has an id (or the ask ended without one). */
  function startAsk(question: AskQuestion): { job: Job; posted: Promise<void>; finished: Promise<AskResult> } {
    const job = jobs.start();
    let markPosted: () => void = () => undefined;
    const posted = new Promise<void>((resolve) => (markPosted = resolve));
    const onStep = (step: Step) => {
      job.timeline.push(step);
      if (step.step === 'asked' && step.taskId) {
        jobs.name(job, step.taskId);
        markPosted();
      }
    };
    const finished = blitz
      .askHuman(question, { ...opts.askOptions, onStep, onDebug: (line) => log(`  [${job.taskId ?? 'no task'}] ${line}`) })
      .catch((e: unknown): AskResult => {
        // A bug, not an outcome. Say so plainly instead of leaving the caller waiting.
        log(`ask crashed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        return {
          ok: false,
          reason: 'server_error',
          message: 'The AI program hit an unexpected error.',
          taskId: job.taskId,
          paid: 0,
          fee: 0,
          payMs: null,
          receipts: [],
          payments: [],
          proofSent: false,
          totalMs: Date.now() - job.startedAt,
        };
      })
      .then((result) => {
        jobs.finish(job, result);
        markPosted();
        log(
          `ask ${job.taskId ?? '(not posted)'}: ${result.ok ? 'answered' : result.reason}, paid ${result.paid} + fee ${result.fee} shannons` +
            (result.payMs === null ? '' : `, ${result.payMs} ms`),
        );
        return result;
      });
    return { job, posted, finished };
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
    guard(req);

    if (req.method === 'POST' && url.pathname === '/ask') {
      const question = toQuestion(await readJson(req));
      const { job, posted, finished } = startAsk(question);
      if (url.searchParams.get('wait') === '0') {
        await posted;
        return send(res, job.state === 'done' ? 200 : 202, viewOf(job));
      }
      await finished;
      return send(res, 200, viewOf(job));
    }

    const m = url.pathname.match(/^\/ask\/([A-Za-z0-9_-]{1,64})$/);
    if (req.method === 'GET' && m?.[1]) {
      const job = jobs.get(m[1]);
      return job ? send(res, 200, viewOf(job)) : send(res, 404, { error: 'not_found' });
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      return send(res, 200, { ok: true, ...(await blitz.status()), asks: jobs.counts() });
    }
    send(res, 404, { error: 'not_found' });
  }

  return http.createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.code });
      log(`request failed: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) send(res, 500, { error: 'server_error' });
    });
  });
}
