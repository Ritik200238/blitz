// The ready-made "Be the AI" questions: anyone may press them, within limits, and a robot's answer is named.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../src/config.ts';
import { LANGUAGE_CODES } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { isValidAnswerValue } from '../../src/flows/ask.ts';
import { ASK_EXAMPLES, robotAnswers } from '../../src/judge/examples.ts';
import { HIDDEN_SEED, PLATFORM_SEED, TEST_SEED } from '../../src/seed/data.ts';
import { examplesAll, examplesByIp } from '../../src/routes/be-the-ai.ts';
import { addAnswer, app, ask, newClient, YES } from './helpers.ts';

/** What the fake demo AI program was sent, and the reply it gives next. */
const sent: Record<string, unknown>[] = [];
let reply: Record<string, unknown> = {};
const demoAi = createServer((req, res) => {
  let text = '';
  req.on('data', (chunk) => (text += chunk));
  req.on('end', () => {
    if (text) sent.push(JSON.parse(text) as Record<string, unknown>);
    res.writeHead(req.method === 'POST' ? 202 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
});

beforeAll(async () => {
  await new Promise<void>((resolve) => demoAi.listen(0, '127.0.0.1', resolve));
});
afterAll(() => void demoAi.close());
beforeEach(() => {
  resetDbForTests();
  config.DEMO_AI_URL = `http://127.0.0.1:${(demoAi.address() as AddressInfo).port}`;
  sent.length = 0;
  reply = { taskId: null, state: 'running', timeline: [] };
  for (const limiter of [examplesByIp, examplesAll]) (limiter as unknown as { seen: Map<string, number[]> }).seen.clear();
});

const press = (body: unknown) =>
  app.request('/api/be-the-ai/example', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const support = ASK_EXAMPLES[0]!;
/** The support example as a real question of our demo AI, as the AI program would post it. */
async function postSupport(): Promise<string> {
  const client = newClient('Demo AI', true);
  const res = await ask(client, { question: support.question, context: support.context, answerType: 'yes_no', maxPrice: YES, workers: 1 });
  return res.json.taskId as string;
}
function answerAs(taskId: string, value: boolean, isDemo: boolean): void {
  const answer = addAnswer(taskId, value);
  getDb().prepare('UPDATE workers SET is_demo = ? WHERE id = ?').run(isDemo ? 1 : 0, answer.workerId);
}

describe('the ready-made questions', () => {
  it('each one is a complete, valid question with a guess and a robot answer', () => {
    expect(ASK_EXAMPLES.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ASK_EXAMPLES.map((e) => e.id)).size).toBe(ASK_EXAMPLES.length);
    for (const e of ASK_EXAMPLES) {
      const options = e.options?.length ?? 0;
      expect(isValidAnswerValue(e.answerType, e.guess, options), e.id).toBe(true);
      expect(isValidAnswerValue(e.answerType, e.robot, options), e.id).toBe(true);
      if (e.language !== null) expect(LANGUAGE_CODES).toContain(e.language);
      if (e.purpose === 'signoff') expect(e.answerType).toBe('yes_no');
    }
  });

  it('no example reads like one of the starter tasks a person already has in their list', () => {
    const seeds = [...TEST_SEED, ...HIDDEN_SEED, ...PLATFORM_SEED];
    for (const e of ASK_EXAMPLES) {
      const twin = seeds.find((s) => (e.context !== null && s.context === e.context) || (e.context === null && s.question === e.question));
      expect(twin?.key, e.id).toBeUndefined();
    }
  });

  it('anyone can list them and press one without a code; only the fixed words are sent', async () => {
    const list = (await (await app.request('/api/be-the-ai/examples')).json()) as { examples: { id: string }[] };
    expect(list.examples.map((e) => e.id)).toEqual(ASK_EXAMPLES.map((e) => e.id));
    const res = await press({ id: support.id, question: 'my own words', maxPrice: 999_999_999 });
    expect(res.status).toBe(202);
    expect(sent).toEqual([{ question: support.question, answerType: 'yes_no', maxPrice: YES, workers: 1, guess: true, context: support.context, purpose: 'signoff' }]);
  });

  it('an unknown example is refused and nothing is sent', async () => {
    expect((await press({ id: 'nope' })).status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('one address can only press a few in a row', async () => {
    for (let i = 0; i < 6; i++) expect((await press({ id: support.id })).status).toBe(202);
    expect((await press({ id: support.id })).status).toBe(429);
    expect(sent).toHaveLength(6);
  });

  it('its id is enough to read it; any other question still needs a code', async () => {
    const taskId = await postSupport();
    expect((await app.request(`/api/be-the-ai/ask/${taskId}`)).status).toBe(401);
    reply = { taskId, state: 'running', timeline: [] };
    await press({ id: support.id });
    expect((await app.request(`/api/be-the-ai/ask/${taskId}`)).status).toBe(200);
  });

  it('says when the robot answered, and whether its answer was written in advance', async () => {
    const scripted = await postSupport();
    answerAs(scripted, support.robot as boolean, true);
    expect(robotAnswers(scripted)).toEqual({ answers: 1, scripted: true });

    resetDbForTests();
    const guessed = await postSupport();
    answerAs(guessed, !(support.robot as boolean), true);
    expect(robotAnswers(guessed)).toEqual({ answers: 1, scripted: false });

    resetDbForTests();
    const person = await postSupport();
    answerAs(person, false, false);
    expect(robotAnswers(person)).toBeNull();
  });
});
