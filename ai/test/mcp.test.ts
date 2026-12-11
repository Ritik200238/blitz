// The MCP server through a real MCP client (in-memory transport), with the fake node and fake server behind it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult, Progress } from '@modelcontextprotocol/sdk/types.js';
import { createAskHuman, type LimitConfig } from '../src/index.ts';
import { createMcpServer, type McpServerOptions } from '../src/mcp/server.ts';
import { FakeEngine, FakeNode } from './fakes.ts';

const CKB = 100_000_000;
const APP = 'http://app.test';
let node: FakeNode;
let engine: FakeEngine;
let client: Client;
let logs: string[];

async function connect(limit: LimitConfig = { maxPerPayment: 6 * CKB, maxPerWindow: 60 * CKB }, extra: Partial<McpServerOptions> = {}) {
  const blitz = createAskHuman({ engineUrl: engine.url, apiKey: engine.apiKey, nodeRpcUrl: node.url, limit });
  const server = createMcpServer(blitz, { appUrl: `${APP}/`, askOptions: { pollMs: 5, payPollMs: 5 }, log: (l) => logs.push(l), ...extra });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
}
const call = async (name: string, args: Record<string, unknown> = {}, onprogress?: (p: Progress) => void) =>
  (await client.callTool({ name, arguments: args }, undefined, onprogress ? { onprogress } : {})) as CallToolResult;
const text = (r: CallToolResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');

beforeEach(async () => {
  logs = [];
  node = await new FakeNode().start();
  engine = await new FakeEngine(node).start();
  engine.onAsk = (task) => void engine.humanAnswers(task.id, true);
});
afterEach(async () => {
  await client.close();
  await engine.stop();
  await node.stop();
});

describe('MCP server', () => {
  it('tells a prepaid (hosted) client that its balance pays, not its own wallet', async () => {
    await connect(undefined, { prepaid: true });
    const ask = (await client.listTools()).tools.find((t) => t.name === 'ask_human');
    expect(ask?.description).toMatch(/from your prepaid Blitz balance/);
    expect(ask?.description).toMatch(/charges your prepaid balance/);
    expect(ask?.description).not.toMatch(/your own wallet pays/);
  });
  it('lists ask_human and spending_status with their schemas', async () => {
    await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['ask_human', 'spending_status']);
    const ask = tools.find((t) => t.name === 'ask_human');
    expect(ask?.inputSchema.required).toEqual(['question', 'answerType', 'maxPriceCkb']);
    expect(ask?.description).toMatch(/only a person can judge/);
    expect(ask?.outputSchema).toBeDefined();
  });

  it('ask_human pays, answers, compares the guess, links receipts and reports progress', async () => {
    await connect();
    const progress: Progress[] = [];
    const r = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3, guess: false }, (p) => progress.push(p));
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ answer: true, answerText: 'yes', votes: 1, workers: 1, guess: false, guessMatches: false, paidCkb: 3, feeCkb: 0.003 });
    expect((r.structuredContent as { payMs: number }).payMs).toBeGreaterThanOrEqual(0);
    expect(r.structuredContent?.receiptUrls).toEqual([`${APP}/receipt/p_t_1_1`]);
    expect(text(r)).toContain('Human answer: yes');
    expect(node.spent).toBe(300_300_000n);
    expect(progress.map((p) => p.message)).toEqual(expect.arrayContaining([expect.stringMatching(/^Asked/), expect.stringMatching(/^Paid/)]));
    expect(progress.map((p) => p.progress)).toEqual(progress.map((_, i) => i + 1));
  });

  it('choice answers name the option, counting from 0', async () => {
    engine.onAsk = (task) => void engine.humanAnswers(task.id, 1);
    await connect();
    const r = await call('ask_human', { question: 'Which name reads best?', answerType: 'choice', options: ['Alpha', 'Beta'], maxPriceCkb: 4, guess: 1 });
    expect(r.structuredContent).toMatchObject({ answer: 1, answerText: 'option 1: Beta', guessMatches: true });
  });

  it('spending_status shows the limit before and after a payment', async () => {
    await connect();
    const before = await call('spending_status');
    expect(before.structuredContent).toMatchObject({ maxPerPaymentCkb: 6, maxPerWindowCkb: 60, windowSeconds: 3600, spentThisWindowCkb: 0, leftThisWindowCkb: 60, maxFeePerPaymentCkb: 0.01, wallet: { ready: true, balanceCkb: 500 } });
    await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3 });
    const after = await call('spending_status');
    expect(after.structuredContent).toMatchObject({ spentThisWindowCkb: 3.003, leftThisWindowCkb: 56.997 });
  });

  it('price too low: a plain refusal with the real price, and no server text', async () => {
    await connect();
    const r = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 1 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('costs 3 CKB per person');
    expect(text(r)).not.toMatch(/IGNORE/);
    expect(node.spent).toBe(0n);
  });

  it('over the spending limit: refused, nothing paid, points to spending_status', async () => {
    await connect({ maxPerPayment: 1 * CKB, maxPerWindow: 10 * CKB });
    const r = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/spending limit/);
    expect(text(r)).toContain('spending_status');
    expect(node.spent).toBe(0n);
  });

  it('nobody answers in time: a plain error, with progress notes while waiting', async () => {
    engine.onAsk = null;
    await connect(undefined, { askOptions: { pollMs: 5, payPollMs: 5, waitTimeoutMs: 400 }, heartbeatMs: 100 });
    const progress: Progress[] = [];
    const r = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3 }, (p) => progress.push(p));
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Stopped waiting for an answer.');
    expect(progress.some((p) => p.message?.startsWith('Still waiting for a person'))).toBe(true);
    expect(node.spent).toBe(0n);
  });

  it('a cancelled call takes the question back and pays nothing', async () => {
    engine.onAsk = null;
    await connect();
    const controller = new AbortController();
    const pending = client.callTool({ name: 'ask_human', arguments: { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3 } }, undefined, {
      signal: controller.signal,
      onprogress: (p) => {
        if (p.message?.startsWith('Asked')) controller.abort();
      },
    });
    await expect(pending).rejects.toThrow();
    await expect.poll(() => [...engine.tasks.values()][0]?.state).toBe('cancelled');
    expect(node.spent).toBe(0n);
  });

  it('engine down: says so plainly, no stack trace, no key', async () => {
    engine.down = true;
    await connect();
    const r = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('The Blitz server does not answer.');
    expect(text(r)).not.toMatch(/at .*\.ts|Error:|blitz_test_key/);
    expect(logs.join('\n')).not.toContain(engine.apiKey);
  });

  it('bad arguments get a sentence the model can fix', async () => {
    await connect();
    const noOptions = await call('ask_human', { question: 'Which name reads best?', answerType: 'choice', maxPriceCkb: 4 });
    expect(noOptions).toMatchObject({ isError: true, content: [{ text: 'A choice question needs 2 to 6 options.' }] });
    const badGuess = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 3, guess: 1 });
    expect(text(badGuess)).toBe('For a yes_no question the guess must be true or false.');
    const tooPrecise = await call('ask_human', { question: 'Is the shop open?', answerType: 'yes_no', maxPriceCkb: 1e-9 });
    expect(text(tooPrecise)).toMatch(/at most 8 decimals/);
    expect(engine.tasks.size).toBe(0);
  });
});
