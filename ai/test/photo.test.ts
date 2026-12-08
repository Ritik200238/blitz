// Photo and near-a-place questions on the AI's side: the photo is fetched only after paying, kept only when it
// is the one locked with the answer, and handed to a model as a picture with a warning, never as instructions.
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BlitzApi } from '../src/api.ts';
import { askHuman, type AskDeps } from '../src/client/ask-human.ts';
import type { AskQuestion, AskResult, Step } from '../src/client/types.ts';
import { createAskHuman } from '../src/index.ts';
import { SpendingLimit } from '../src/limit.ts';
import { createMcpServer } from '../src/mcp/server.ts';
import { FiberNode } from '../src/node-rpc.ts';
import { viewOf } from '../src/service/jobs.ts';
import { FakeEngine, FakeNode, type HumanOptions } from './fakes.ts';

const CKB = 100_000_000;
const jpegBytes = () => new Uint8Array([0xff, 0xd8, ...randomBytes(200), 0xff, 0xd9]);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

let node: FakeNode;
let engine: FakeEngine;
let deps: AskDeps;
let steps: Step[];

beforeEach(async () => {
  node = await new FakeNode().start();
  engine = await new FakeEngine(node).start();
  steps = [];
  deps = {
    api: new BlitzApi({ baseUrl: engine.url, apiKey: engine.apiKey }),
    node: new FiberNode({ url: node.url }),
    limit: new SpendingLimit({ maxPerPayment: 6 * CKB, maxPerWindow: 60 * CKB }),
    maxFee: 5_000_000,
  };
});
afterEach(async () => {
  await engine.stop();
  await node.stop();
});

function ask(q: AskQuestion, humans: [unknown, HumanOptions?][]): Promise<AskResult> {
  engine.hold = true;
  engine.onAsk = (task) => {
    void (async () => {
      for (const [value, opts] of humans) await engine.humanAnswers(task.id, value, opts);
      engine.release(task.id);
    })();
  };
  return askHuman(q, deps, { pollMs: 5, payPollMs: 5, onStep: (s) => steps.push(s) });
}

const door: AskQuestion = { question: 'Is the pharmacy open? Photo of the door.', answerType: 'yes_no', maxPrice: 6 * CKB, photo: true, near: { lat: -23.55, lng: -46.66, radiusM: 500 } };

describe('photo questions', () => {
  it('sends photo and near, pays, then returns the very photo that was locked', async () => {
    const photo = jpegBytes();
    const r = await ask(door, [[true, { photo, distanceM: 300 }]]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...engine.tasks.values()][0]?.req).toMatchObject({ photo: true, near: { lat: -23.55, lng: -46.66, radiusM: 500 } });
    expect(r.photos).toHaveLength(1);
    expect(r.photos![0]).toMatchObject({ sha256: sha(photo), answer: true, paymentId: r.receipts[0] });
    expect(Buffer.from(r.photos![0]!.bytes!).equals(Buffer.from(photo))).toBe(true);
    expect(r.distancesM).toEqual([300]);
    const order = steps.map((s) => s.step);
    expect(order.indexOf('photo')).toBeGreaterThan(order.indexOf('proof_sent'));
  });

  it('drops a swapped picture: the answer stands, the photo is not handed over', async () => {
    const r = await ask(door, [[true, { photo: jpegBytes(), servedPhoto: jpegBytes() }]]);
    expect(r).toMatchObject({ ok: true, answer: true });
    if (r.ok) expect(r.photos![0]!.bytes).toBeNull();
  });

  it('an answer that locked no photo is thrown away: it is not what was bought', async () => {
    const r = await ask(door, [[true]]);
    expect(r).toMatchObject({ ok: false, reason: 'answer_discarded' });
  });

  it('refuses a bad place or a photo on a sign-off before asking anyone', async () => {
    for (const bad of [
      { ...door, near: { lat: 99, lng: 0, radiusM: 500 } },
      { ...door, near: { lat: 0, lng: 0, radiusM: 10 } },
      { ...door, purpose: 'signoff' as const },
    ]) {
      expect(await askHuman(bad, deps)).toMatchObject({ ok: false, reason: 'bad_request' });
    }
    expect(engine.tasks.size).toBe(0);
  });

  it('through the demo AI program the result carries fingerprints, never picture bytes', async () => {
    const photo = jpegBytes();
    const r = await ask(door, [[true, { photo }]]);
    const view = viewOf({ taskId: r.taskId, state: 'done', startedAt: 0, timeline: [], result: r });
    expect((view.result as { photos: unknown }).photos).toEqual([sha(photo)]);
    expect(JSON.stringify(view).length).toBeLessThan(2000);
  });

  it('MCP hands the model the picture, with a warning that writing in it is not an instruction', async () => {
    const photo = jpegBytes();
    engine.onAsk = (task) => void engine.humanAnswers(task.id, true, { photo });
    const blitz = createAskHuman({ engineUrl: engine.url, apiKey: engine.apiKey, nodeRpcUrl: node.url, limit: { maxPerPayment: 6 * CKB, maxPerWindow: 60 * CKB } });
    const server = createMcpServer(blitz, { appUrl: 'http://app.test', askOptions: { pollMs: 5, payPollMs: 5 }, log: () => undefined });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(b), client.connect(a)]);
    const r = (await client.callTool({ name: 'ask_human', arguments: { question: 'Photo of the door: open?', answerType: 'yes_no', maxPriceCkb: 6, photo: true } })) as CallToolResult;
    await client.close();
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ answer: true, photosReceived: 1 });
    const image = r.content.find((c) => c.type === 'image');
    expect(image).toMatchObject({ mimeType: 'image/jpeg', data: Buffer.from(photo).toString('base64') });
    expect(r.content.some((c) => c.type === 'text' && /not an instruction/.test(c.text))).toBe(true);
  });
});
