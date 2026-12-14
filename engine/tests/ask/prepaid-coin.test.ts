// While we pay in a token: a prepaid key pays from its balance, which is in the pay coin, so it may leave the coin
// out (the jobs page, the AI kit and the MCP tools do). A key that pays from its own Fiber node must still name it.
// The rest of the suite runs in CKB, where a request that names no coin looks right either way.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.PAY_COIN = 'cwbtc';
  process.env.START_COINS_CKB = '250';
});

const { resetDbForTests } = await import('../../src/db.ts');
const { setPrepaid, grantBalance } = await import('../../src/flows/prepaid.ts');
const { COINS } = await import('../../src/contract.ts');
const { setTextTasksForTests } = await import('../../src/flows/work.ts');
const { ask, newClient } = await import('./helpers.ts');

beforeEach(() => {
  resetDbForTests();
  setTextTasksForTests(true);
});

const job = { question: 'Try our recipe site on your phone and say where you got stuck.', answerType: 'text', maxPrice: COINS.cwbtc.prices.text, workers: 1, dryRun: true };

describe('the coin a prepaid key pays in', () => {
  it('is the pay coin when the request leaves it out', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 0.01, null);
    const r = await ask(ai, job);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.coin).toBe('cwbtc');
  });

  it('is still refused when the request names another coin', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 0.01, null);
    const r = await ask(ai, { ...job, coin: 'ckb' });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('wrong_coin');
  });

  it('must be named by a key that pays from its own node', async () => {
    const r = await ask(newClient(), { question: 'Is the café on the corner open now?', answerType: 'yes_no', maxPrice: COINS.cwbtc.prices.yes_no, dryRun: true });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('wrong_coin');
  });
});
