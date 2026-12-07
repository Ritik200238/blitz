// The demo AI program over real HTTP, with the fake node and fake server behind it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAskHuman } from '../src/index.ts';
import { createService } from '../src/service/server.ts';
import { FakeEngine, FakeNode } from './fakes.ts';

const CKB = 100_000_000;
let node: FakeNode;
let engine: FakeEngine;
let server: http.Server;
let url: string;
const JSON_HEADERS = { 'content-type': 'application/json', 'x-blitz-ai': '1' };
const question = { question: 'Is the shop open?', answerType: 'yes_no', maxPrice: 3 * CKB, guess: false };

async function start(token?: string) {
  const blitz = createAskHuman({ engineUrl: engine.url, apiKey: engine.apiKey, nodeRpcUrl: node.url, limit: { maxPerPayment: 6 * CKB, maxPerWindow: 60 * CKB } });
  server = createService({ blitz, token, askOptions: { pollMs: 5, payPollMs: 5 } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
beforeEach(async () => {
  node = await new FakeNode().start();
  engine = await new FakeEngine(node).start();
  engine.onAsk = (task) => void engine.humanAnswers(task.id, true);
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await engine.stop();
  await node.stop();
});

describe('demo AI program', () => {
  it('POST /ask returns the result and the timeline; /status shows the limit and the pay line', async () => {
    await start();
    const res = await fetch(`${url}/ask`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(question) });
    const body = (await res.json()) as { state: string; timeline: { step: string }[]; result: { ok: boolean; answer: boolean; paid: number } };
    expect(res.status).toBe(200);
    expect(body.state).toBe('done');
    expect(body.result).toMatchObject({ ok: true, answer: true, paid: 3 * CKB });
    expect(body.timeline.map((s) => s.step).filter((s) => s !== 'waiting')).toEqual(['asked', 'offer', 'checked', 'limit_ok', 'paying', 'paid', 'unlocked', 'proof_sent', 'done']);
    const status = (await (await fetch(`${url}/status`)).json()) as { limit: { used: number; left: number }; payLine: { ready: boolean; balance: number }; asks: object };
    expect(status.limit).toMatchObject({ used: 300_300_000, left: 60 * CKB - 300_300_000 });
    expect(status.payLine).toMatchObject({ ready: true, balance: 500 * CKB - 300_300_000 });
    expect(status.asks).toEqual({ running: 0, finished: 1 });
  });

  it('?wait=0 answers at once with the task id, then the timeline can be polled', async () => {
    engine.onAsk = null;
    await start();
    const res = await fetch(`${url}/ask?wait=0`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(question) });
    const first = (await res.json()) as { taskId: string; state: string };
    expect(res.status).toBe(202);
    expect(first.state).toBe('running');
    await engine.humanAnswers(first.taskId, false);
    let view: { state: string; result: { ok: boolean; answer: boolean } | null } = { state: 'running', result: null };
    for (let i = 0; i < 200 && view.state !== 'done'; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      view = (await (await fetch(`${url}/ask/${first.taskId}`)).json()) as typeof view;
    }
    expect(view.result).toMatchObject({ ok: true, answer: false });
    expect((await fetch(`${url}/ask/t_nope`)).status).toBe(404);
  });

  it('a refusal before the question is posted comes back at once', async () => {
    await start();
    const res = await fetch(`${url}/ask?wait=0`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...question, maxPrice: 1 }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ taskId: null, state: 'done', result: { ok: false, reason: 'price_too_low', requiredPrice: 3 * CKB } });
  });

  it('refuses what a web page could send, so a page cannot move money', async () => {
    await start();
    const body = JSON.stringify(question);
    const post = (headers: Record<string, string>) => fetch(`${url}/ask`, { method: 'POST', headers, body });
    expect((await post({ 'content-type': 'application/json' })).status).toBe(403); // no custom header
    expect((await post({ 'content-type': 'text/plain', 'x-blitz-ai': '1' })).status).toBe(415);
    expect((await post({ ...JSON_HEADERS, origin: 'http://localhost:3000' })).status).toBe(403);
    expect((await fetch(`${url}/status`, { headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await fetch(`${url}/ask`, { method: 'OPTIONS' })).status).toBe(405);
    expect(node.sent).toHaveLength(0);
    expect(engine.tasks.size).toBe(0);
  });

  it('with a token set, callers must send it', async () => {
    await start('s3cret-token');
    expect((await fetch(`${url}/status`)).status).toBe(401);
    expect((await fetch(`${url}/ask`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(question) })).status).toBe(401);
    expect((await fetch(`${url}/status`, { headers: { authorization: 'Bearer s3cret-token' } })).status).toBe(200);
    expect(engine.tasks.size).toBe(0);
  });

  it('bad JSON and oversized bodies are refused', async () => {
    await start();
    expect((await fetch(`${url}/ask`, { method: 'POST', headers: JSON_HEADERS, body: '{nope' })).status).toBe(400);
    expect((await fetch(`${url}/ask`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ question: 'x'.repeat(20_000) }) })).status).toBe(413);
  });
});
