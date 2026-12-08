// "Be the AI" while we pay in a token. The rest of the suite runs in CKB (vitest.config.ts), where a request
// that names no coin looks right; this file sets the token before anything reads the settings.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.PAY_COIN = 'cwbtc';
  process.env.START_COINS_CKB = '250';
});

const { buildApp } = await import('../../src/app.ts');
const { PAY } = await import('../../src/coin.ts');
const { config } = await import('../../src/config.ts');
const { resetDbForTests } = await import('../../src/db.ts');
const { createJudgeCode } = await import('../../src/judge/codes.ts');

let code = '';
const forwarded: Record<string, unknown>[] = [];
const demoAi = createServer((req, res) => {
  let text = '';
  req.on('data', (chunk) => (text += chunk));
  req.on('end', () => {
    forwarded.push(JSON.parse(text) as Record<string, unknown>);
    res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ taskId: null, state: 'running', timeline: [] }));
  });
});

beforeAll(async () => {
  await new Promise<void>((resolve) => demoAi.listen(0, '127.0.0.1', resolve));
  resetDbForTests();
  config.DEMO_AI_URL = `http://127.0.0.1:${(demoAi.address() as AddressInfo).port}`;
  code = createJudgeCode({ label: 'token test', budgetCoins: 0.001 }).code;
});
afterAll(() => void demoAi.close());

describe('Be the AI when workers are paid in a token', () => {
  it('passes a question on to the demo AI', async () => {
    expect(PAY.id).toBe('cwbtc');
    const res = await buildApp().request('/api/be-the-ai/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-judge-code': code },
      body: JSON.stringify({ question: 'Is the market open today?', answerType: 'yes_no', maxPrice: PAY.prices.yes_no + PAY.photoFee, workers: 1, photo: true }),
    });
    expect(res.status).toBe(202);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({ question: 'Is the market open today?', photo: true });
  });
});
