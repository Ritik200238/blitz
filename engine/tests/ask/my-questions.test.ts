// GET /api/ask (a key's own questions) and the balance history in GET /api/prepaid.
import { beforeEach, describe, expect, it } from 'vitest';
import { fillMissingFees, getDb, resetDbForTests } from '../../src/db.ts';
import { grantBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { answer, readyWorker } from '../accounts/helpers.ts';
import { answerWithOffer, app, ask, call, newClient, paid, status, YES } from './helpers.ts';

const q = { question: 'Is this a photo of a market in Lagos?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
const mine = async (c: ReturnType<typeof newClient>) => (await (await call('GET', '/ask', c.headers)).json()) as { questions: any[] };

beforeEach(() => resetDbForTests());

describe('GET /api/ask', () => {
  it('lists only this key\'s questions, newest first', async () => {
    const a = newClient('A');
    const b = newClient('B');
    const first = (await ask(a, q)).json.taskId;
    const second = (await ask(a, { ...q, question: 'Is this street sign in Portuguese?' })).json.taskId;
    await ask(b, q);
    const list = (await mine(a)).questions;
    expect(list.map((x) => x.taskId)).toEqual([second, first]);
    expect(list[0]).toMatchObject({ state: 'open', price: YES, fee: 0, answers: [], paid: 0, receipts: [], prepaid: false });
  });
  it('needs a key', async () => {
    expect((await call('GET', '/ask', {})).status).toBe(401);
  });
  it('shows a prepaid answer once it is paid, and what it cost', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 5, 'test');
    const t = (await ask(ai, q)).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, true);
    const [row] = (await mine(ai)).questions;
    expect(row).toMatchObject({ taskId: t, prepaid: true, answers: [true], paid: YES });
    expect(row.receipts).toHaveLength(1);
  });
  it('keeps the answer of an unpaid question hidden: it is locked to the AI\'s payment', async () => {
    const ai = newClient();
    const t = (await ask(ai, q)).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, false);
    const [row] = (await mine(ai)).questions;
    expect(row.taskId).toBe(t);
    expect(row.answers).toEqual([]);
    expect(row.paid).toBe(0);
  });
});

describe('an AI paying from its own node', () => {
  it('sees the answer once its payment proof is in', async () => {
    const ai = newClient();
    const t = (await ask(ai, q)).json.taskId as string;
    const a = answerWithOffer(t, true, YES);
    expect((await status(ai, t)).status).toBe(402);
    expect((await mine(ai)).questions[0]).toMatchObject({ answers: [], paid: 0 });
    // Paid includes what its node paid our hub to forward it (this test pay line: fnn's default 0.1%), the same
    // on the status reply and on My questions.
    const hubFee = Math.ceil((YES * 1000) / 1_000_000);
    expect((await paid(ai, t, [a])).json).toMatchObject({ status: 'settled', paid: YES + hubFee });
    expect((await status(ai, t)).json).toMatchObject({ status: 'settled', paid: YES + hubFee, fee: hubFee });
    expect((await mine(ai)).questions[0]).toMatchObject({ state: 'settled', answers: [true], paid: YES + hubFee, feesPaid: hubFee, receipts: [a.paymentId] });
    // A receipt recorded before fees were stored is filled in from the rate saved with it, once.
    getDb().prepare('UPDATE payments SET fee = NULL, paid_at = ? WHERE id = ?').run(Date.UTC(2026, 11, 10), a.paymentId);
    expect(fillMissingFees(getDb())).toBe(1);
    expect(getDb().prepare('SELECT fee FROM payments WHERE id = ?').get(a.paymentId)).toEqual({ fee: hubFee });
    expect(fillMissingFees(getDb())).toBe(0);
  });
});

describe('balance history', () => {
  it('lists grants and spends, newest first', async () => {
    const ai = newClient();
    setPrepaid(ai.id, true);
    grantBalance(ai.id, 5, 'welcome');
    const t = (await ask(ai, q)).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await answer(app, w, t, true);
    const res = (await (await call('GET', '/prepaid', ai.headers)).json()) as { moves: any[] };
    expect(res.moves.map((m) => m.kind)).toEqual(['spend', 'grant']);
    expect(res.moves[0]).toMatchObject({ amount: YES, taskId: t });
    expect(res.moves[1]).toMatchObject({ note: 'welcome' });
  });
});
