// POST /api/ask, GET /api/ask/:id, POST /api/ask/:id/paid, DELETE /api/ask/:id
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDbForTests, getDb } from '../../src/db.ts';
import { ASK_LIMITS, expireOverdueAsks } from '../../src/flows/ask.ts';
import { tickOnce } from '../../src/ticker.ts';
import { SWAP_BLOCK_REASON } from '../../src/flows/after-paid.ts';
import { lockAnswer } from '../../src/fiber/swap.ts';
import { sha256Hex } from '../../src/util.ts';
import { noteVisible } from '../../src/accounts/presence.ts';
import { addAnswer, addJudgeCode, addOffer, addPayment, answerWithOffer, ask, call, events, newClient, newSecret, paid, paymentRow, judgeRow, YES, CHOICE, NUM, setTaskState, status, taskRow, type Client } from './helpers.ts';

let ai: Client;
beforeEach(() => {
  vi.useRealTimers();
  resetDbForTests();
  ai = newClient();
});
/** What our hub takes to forward one YES payment over a test pay line (fnn's default 0.1%, rounded up). In `paid`. */
const HUB = Math.ceil((YES * 1000) / 1_000_000);
const yesNo = { question: 'Is this sentence natural Hindi?', answerType: 'yes_no', maxPrice: YES };
const asked = async (body: object = yesNo) => (await ask(ai, body)).json.taskId as string;

describe('asking', () => {
  it('stores an open AI task with our price and a 30 minute deadline', async () => {
    const r = await ask(ai, { ...yesNo, guess: false, context: '  shown under the question ' });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ price: YES, workers: 1 });
    const t = taskRow(r.json.taskId as string);
    expect(t).toMatchObject({ kind: 'ai', state: 'open', price: YES, workers_needed: 1, ai_client_id: ai.id, ai_guess: 'false', max_price: YES, options: null, context: 'shown under the question', judge_code: null });
    expect(t.expires_at - t.created_at).toBe(30 * 60_000);
    expect(events('ask.created')).toHaveLength(1);
  });
  it('prices by answer type and accepts 3 workers', async () => {
    expect((await ask(ai, { question: 'Which one?', answerType: 'choice', options: ['a', 'b'], maxPrice: 3 * CHOICE, workers: 3, guess: 1 })).json).toMatchObject({ price: CHOICE, workers: 3 });
    expect((await ask(ai, { question: 'How many?', answerType: 'number', maxPrice: NUM, guess: 2.5 })).json).toMatchObject({ price: NUM });
  });
  it('refuses a max price below our price with 422 and says the price', async () => {
    const r = await ask(ai, { ...yesNo, maxPrice: YES - 1 });
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ error: 'price_too_low', price: YES });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
  });
  it('needs a known API key; the key itself is never stored', async () => {
    expect((await call('POST', '/ask', { 'content-type': 'application/json' }, yesNo)).status).toBe(401);
    expect((await call('POST', '/ask', { authorization: 'Bearer blitz_wrong', 'content-type': 'application/json' }, yesNo)).status).toBe(401);
    const row = getDb().prepare('SELECT * FROM ai_clients').get() as Record<string, string>;
    expect(row.api_key_hash).toBe(sha256Hex(ai.apiKey));
    expect(JSON.stringify(row)).not.toContain(ai.apiKey);
    expect(JSON.stringify(getDb().prepare('SELECT * FROM events').all())).not.toContain(ai.apiKey);
  });
  it.each([
    ['no question', { ...yesNo, question: undefined }, 'bad_question'],
    ['question too short', { ...yesNo, question: ' a ' }, 'bad_question'],
    ['question too long', { ...yesNo, question: 'x'.repeat(501) }, 'bad_question'],
    ['question with a hidden direction character', { ...yesNo, question: 'Is this ‮ok?' }, 'bad_question'],
    ['context too long', { ...yesNo, context: 'x'.repeat(2001) }, 'bad_context'],
    ['unknown answer type', { ...yesNo, answerType: 'essay' }, 'bad_answer_type'],
    // Written work is off unless the server switches it on (TEXT_TASKS=on).
    ['written work while it is off', { ...yesNo, answerType: 'text' }, 'text_tasks_off'],
    ['options on a yes/no question', { ...yesNo, options: ['a', 'b'] }, 'bad_options'],
    ['choice without options', { ...yesNo, answerType: 'choice', maxPrice: CHOICE }, 'bad_options'],
    ['one option', { ...yesNo, answerType: 'choice', options: ['a'], maxPrice: CHOICE }, 'bad_options'],
    ['seven options', { ...yesNo, answerType: 'choice', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], maxPrice: CHOICE }, 'bad_options'],
    ['an option that is too long', { ...yesNo, answerType: 'choice', options: ['a', 'x'.repeat(81)], maxPrice: CHOICE }, 'bad_options'],
    ['an empty option', { ...yesNo, answerType: 'choice', options: ['a', '  '], maxPrice: CHOICE }, 'bad_options'],
    ['an option that is not text', { ...yesNo, answerType: 'choice', options: ['a', 5], maxPrice: CHOICE }, 'bad_options'],
    ['the same option twice', { ...yesNo, answerType: 'choice', options: ['Yes', 'yes '], maxPrice: CHOICE }, 'bad_options'],
    ['two workers', { ...yesNo, workers: 2 }, 'bad_workers'],
    ['max price as text', { ...yesNo, maxPrice: '300000000' }, 'bad_max_price'],
    ['max price with a fraction', { ...yesNo, maxPrice: 3.5 }, 'bad_max_price'],
    ['max price zero', { ...yesNo, maxPrice: 0 }, 'bad_max_price'],
    ['guess of the wrong kind', { ...yesNo, guess: 1 }, 'bad_guess'],
    ['guess as text', { ...yesNo, guess: 'yes' }, 'bad_guess'],
    ['choice guess out of range', { ...yesNo, answerType: 'choice', options: ['a', 'b'], maxPrice: CHOICE, guess: 2 }, 'bad_guess'],
    ['a field we do not know', { ...yesNo, maxprice: 1 }, 'unknown_field'],
  ])('refuses %s', async (_name, body, error) => {
    const r = await ask(ai, body);
    expect(r.status).toBe(400);
    expect(r.json.error).toBe(error);
  });
  it('refuses a body that is not JSON, an array, or too big', async () => {
    expect((await call('POST', '/ask', ai.headers, [yesNo])).status).toBe(400);
    expect((await (await import('./helpers.ts')).app.request('/api/ask', { method: 'POST', headers: ai.headers, body: '{nope' })).status).toBe(400);
    expect((await call('POST', '/ask', ai.headers, { ...yesNo, context: 'x'.repeat(20_000) })).status).toBe(413);
  });
  it('one AI cannot flood the task list', async () => {
    for (let i = 0; i < ASK_LIMITS.maxOpenPerClient; i += 1) expect((await ask(ai, yesNo)).status).toBe(202);
    expect((await ask(ai, yesNo)).status).toBe(429);
  });
  it('is refused while the app is paused', async () => {
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('paused', '1')").run();
    expect((await ask(ai, yesNo)).status).toBe(503);
  });
});

describe('status', () => {
  it('waiting -> payment_required -> settled, driven by the other parts\' rows', async () => {
    const id = await asked();
    expect(await status(ai, id)).toMatchObject({ status: 202, json: { status: 'waiting', answers: 0, needed: 1 } });

    addAnswer(id, null, 'started'); // someone opened the task
    expect((await status(ai, id)).json).toMatchObject({ status: 'waiting', answers: 0 });
    getDb().prepare('DELETE FROM answers').run();

    const answer = addAnswer(id, true);
    const paymentId = addPayment(id, answer, YES, 'awaiting_channel'); // passed, pay line not ready yet
    expect(await status(ai, id)).toMatchObject({ status: 202, json: { status: 'waiting', answers: 1, needed: 1 } });
    getDb().prepare("UPDATE payments SET state = 'awaiting_invoice' WHERE id = ?").run(paymentId);
    expect((await status(ai, id)).status).toBe(202);

    const secret = newSecret();
    addOffer(paymentId, { invoice: 'fibt1theinvoice', paymentHash: secret.paymentHash });
    const offered = await status(ai, id);
    expect(offered.status).toBe(402);
    expect(offered.header).toBe('L402 invoice="fibt1theinvoice"');
    expect(offered.json).toMatchObject({ status: 'payment_required', total: YES });
    expect(offered.json.offers).toHaveLength(1);
    expect(offered.json.offers[0]).toMatchObject({ paymentId, invoice: 'fibt1theinvoice', paymentHash: secret.paymentHash, amount: YES, lastHop: { fee_rate: '0x3e8' } });
    expect(Object.keys(offered.json.offers[0]).sort()).toEqual(['amount', 'ciphertext', 'distanceM', 'invoice', 'iv', 'lastHop', 'paymentHash', 'paymentId', 'photo']);
    expect(events('ask.offered')).toHaveLength(1);
    await status(ai, id);
    expect(events('ask.offered')).toHaveLength(1); // asking again is not a new offer

    expect(await paid(ai, id, [secret])).toMatchObject({ status: 200, json: { status: 'settled', paid: YES + HUB, receipts: [paymentId] } });
    expect(await status(ai, id)).toMatchObject({ status: 200, json: { status: 'settled', paid: YES + HUB, receipts: [paymentId] } });
  });

  it('an offer is not handed to the AI while the page of the person is off screen, and is once it is back', async () => {
    const id = await asked();
    const answer = addAnswer(id, true);
    const paymentId = addPayment(id, answer, YES);
    addOffer(paymentId, { invoice: 'fibt1theinvoice', paymentHash: newSecret().paymentHash });
    noteVisible(answer.workerId, false);
    expect((await status(ai, id)).status).toBe(202); // the AI would pay at once, into a page that may be frozen
    noteVisible(answer.workerId, true);
    const offered = await status(ai, id);
    expect(offered.status).toBe(402);
    expect(offered.json.offers).toHaveLength(1);
  });

  it('an offer with a missing field is not handed out', async () => {
    const id = await asked();
    const paymentId = addPayment(id, addAnswer(id, true), YES);
    addOffer(paymentId, { paymentHash: newSecret().paymentHash });
    getDb().prepare('UPDATE payments SET last_hop = NULL WHERE id = ?').run(paymentId);
    expect((await status(ai, id)).status).toBe(202);
  });

  it('3 workers: waits until checking is finished, then offers every passed answer', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    addAnswer(id, true, 'pending');
    addAnswer(id, false, 'pending');
    expect((await status(ai, id)).json).toMatchObject({ status: 'waiting', answers: 2, needed: 3 });
    // The third answer arrives; the accounts part decides: two agree, one does not.
    getDb().prepare('DELETE FROM answers').run();
    const a = answerWithOffer(id, true, YES);
    const second = addPayment(id, addAnswer(id, true), YES);
    addAnswer(id, false, 'failed');
    expect((await status(ai, id)).status).toBe(202); // one invoice still missing
    const b = newSecret();
    addOffer(second, { paymentHash: b.paymentHash });
    const offered = await status(ai, id);
    expect(offered.status).toBe(402);
    expect(offered.json.offers).toHaveLength(2);
    expect(offered.json.total).toBe(2 * YES);

    const partial = await paid(ai, id, [a]);
    expect(partial.status).toBe(402); // one worker still unpaid
    expect(partial.json.offers).toHaveLength(1);
    expect(partial.json).not.toHaveProperty('fee'); // a 402 has no "paid", so no fee beside "total"
    expect(taskRow(id).state).toBe('open');
    expect((await paid(ai, id, [b])).json).toMatchObject({ status: 'settled', paid: 2 * (YES + HUB), fee: 2 * HUB });
    expect(taskRow(id).state).toBe('settled');
  });

  it('3 workers who all agree: once 2 of them have offers, the AI gets those; a late third is paid by our server', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    const a = answerWithOffer(id, true, YES);
    const late = addPayment(id, addAnswer(id, true), YES); // this worker's wallet went offline before it made an invoice
    expect((await status(ai, id)).status).toBe(202); // 1 offer is not a majority of 3
    const b = answerWithOffer(id, true, YES);
    setTaskState(id, 'answered');
    const offered = await status(ai, id);
    expect(offered.status).toBe(402);
    expect(offered.json.offers.map((o: { paymentId: string }) => o.paymentId).sort()).toEqual([a.paymentId, b.paymentId].sort());
    expect((await paid(ai, id, [a, b])).json).toMatchObject({ status: 'settled', paid: 2 * (YES + HUB) });
    expect(paymentRow(late)).toMatchObject({ payer: 'server', state: 'awaiting_invoice' });
    expect(events('payment.covered').map((e) => e.payment_id)).toEqual([late]);
  });

  it("the accounts part's 'answered' mark is enough on its own", async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    answerWithOffer(id, true, YES);
    answerWithOffer(id, true, YES);
    addAnswer(id, false, 'pending'); // left as it was
    expect((await status(ai, id)).status).toBe(202);
    setTaskState(id, 'answered');
    expect((await status(ai, id)).status).toBe(402);
  });

  it('no agreement -> 422', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    setTaskState(id, 'no_agreement');
    expect(await status(ai, id)).toMatchObject({ status: 422, json: { status: 'no_agreement' } });
  });

  it('settles by itself when every passed answer is already paid', async () => {
    const id = await asked();
    const { paymentId } = answerWithOffer(id, true, YES);
    getDb().prepare("UPDATE payments SET state = 'paid', paid_at = 1 WHERE id = ?").run(paymentId);
    expect(await status(ai, id)).toMatchObject({ status: 200, json: { status: 'settled', paid: YES } });
  });

  it('a failed payment row is not offered', async () => {
    const id = await asked();
    const { paymentId } = answerWithOffer(id, true, YES);
    getDb().prepare("UPDATE payments SET state = 'failed' WHERE id = ?").run(paymentId);
    expect((await status(ai, id)).status).toBe(202);
  });
});

describe('ownership', () => {
  it('another AI cannot see, pay for, or cancel the task', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    const other = newClient('Other AI');
    expect((await status(other, id)).status).toBe(404);
    expect((await paid(other, id, [secret])).status).toBe(404);
    expect((await call('DELETE', `/ask/${id}`, other.headers)).status).toBe(404);
    expect((await status(ai, 't_nope')).status).toBe(404);
    expect(paymentRow(secret.paymentId).state).toBe('invoiced');
  });
  it('tasks that are not AI questions are invisible here', async () => {
    getDb().prepare("INSERT INTO tasks (id, kind, question, answer_type, price, ai_client_id, created_at) VALUES ('t_plat', 'platform', 'q', 'yes_no', 1, ?, 1)").run(ai.id);
    expect((await status(ai, 't_plat')).status).toBe(404);
  });
});

describe('proof of payment', () => {
  it('marks the payment paid with our own timing and logs it without the secret', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    await status(ai, id); // offer handed out: the clock starts
    getDb().prepare('UPDATE payments SET pay_started_at = pay_started_at - 420 WHERE id = ?').run(secret.paymentId);
    const r = await paid(ai, id, [{ paymentHash: secret.paymentHash.toUpperCase().replace('0X', ''), preimage: secret.preimage }]);
    expect(r.status).toBe(200);
    const p = paymentRow(secret.paymentId);
    // The fee is what our hub's pay line really took to forward it: this test line has fnn's default 0.1%.
    expect(p).toMatchObject({ state: 'paid', preimage: secret.preimage, fee: Math.ceil((YES * 1000) / 1_000_000) });
    expect(p.pay_ms).toBeGreaterThanOrEqual(420);
    expect(p.pay_ms).toBeLessThan(2000);
    expect(p.paid_at).toBeGreaterThan(0);
    expect(taskRow(id)).toMatchObject({ state: 'settled' });
    expect(taskRow(id).settled_at).toBeGreaterThan(0);
    expect(events('payment.paid')).toHaveLength(1);
    expect(events('ask.settled')).toHaveLength(1);
    expect(JSON.stringify(getDb().prepare('SELECT * FROM events').all())).not.toContain(secret.preimage.slice(2));
  });
  it('pay_ms stays empty when the offer was never handed out', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    await paid(ai, id, [secret]);
    expect(paymentRow(secret.paymentId)).toMatchObject({ state: 'paid', pay_ms: null });
  });
  it('a wrong secret changes nothing', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    const r = await paid(ai, id, [{ paymentHash: secret.paymentHash, preimage: newSecret().preimage }]);
    expect(r).toMatchObject({ status: 422, json: { error: 'bad_proof' } });
    expect(paymentRow(secret.paymentId)).toMatchObject({ state: 'invoiced', preimage: null });
    expect(taskRow(id).state).toBe('open');
  });
  it('one wrong proof among good ones: the good ones count, the wrong one is skipped', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    const a = answerWithOffer(id, true, YES);
    const b = answerWithOffer(id, true, YES);
    answerWithOffer(id, true, YES);
    const unknown = newSecret();
    const r = await paid(ai, id, [a, { paymentHash: b.paymentHash, preimage: a.preimage }, unknown]);
    expect(r.status).toBe(402);
    expect(paymentRow(a.paymentId).state).toBe('paid');
    expect(paymentRow(b.paymentId).state).toBe('invoiced');
    expect(events('payment.paid')).toHaveLength(1);
  });
  it("a judge's budget is spent once, when the payment first becomes paid, never on a replay", async () => {
    addJudgeCode('JUDGE-BUDGET-1', 10 * YES);
    const id = await asked({ ...yesNo, workers: 3 });
    getDb().prepare('UPDATE tasks SET judge_code = ? WHERE id = ?').run('JUDGE-BUDGET-1', id);
    const a = answerWithOffer(id, true, YES);
    const b = answerWithOffer(id, true, YES);
    await paid(ai, id, [a]);
    expect(judgeRow('JUDGE-BUDGET-1').used).toBe(YES);
    await paid(ai, id, [a, b]);
    await paid(ai, id, [a, b]);
    expect(judgeRow('JUDGE-BUDGET-1').used).toBe(2 * YES);
  });
  it('not one good proof: refused and nothing changes', async () => {
    const id = await asked();
    const mine = answerWithOffer(id, true, YES);
    const otherTask = await asked();
    const other = answerWithOffer(otherTask, true, YES);
    expect(await paid(ai, id, [other, { paymentHash: mine.paymentHash, preimage: other.preimage }])).toMatchObject({ status: 422, json: { error: 'bad_proof' } });
    expect(paymentRow(other.paymentId).state).toBe('invoiced');
    expect(paymentRow(mine.paymentId).state).toBe('invoiced');
  });
  it('the proof is checked against the answer: a wallet that locked something else is flagged and stopped, the AI still settles', async () => {
    const id = await asked();
    const answer = addAnswer(id, true);
    const paymentId = addPayment(id, answer, YES);
    const wrong = lockAnswer({ taskId: id, answerId: answer.answerId, type: 'yes_no', value: false });
    addOffer(paymentId, { paymentHash: wrong.paymentHash, ciphertext: wrong.ciphertext, iv: wrong.iv });
    expect((await paid(ai, id, [wrong])).json).toMatchObject({ status: 'settled', paid: YES + HUB });
    expect(JSON.parse(events('payment.flag')[0]!.data)).toMatchObject({ problem: 'wrong_answer', payer: 'ai' });
    expect(getDb().prepare('SELECT blocked, blocked_reason FROM workers WHERE id = ?').get(answer.workerId)).toEqual({ blocked: 1, blocked_reason: SWAP_BLOCK_REASON });
  });
  it('a wallet that locked the right answer is not flagged', async () => {
    const id = await asked();
    const answer = addAnswer(id, true);
    const paymentId = addPayment(id, answer, YES);
    const right = lockAnswer({ taskId: id, answerId: answer.answerId, type: 'yes_no', value: true });
    addOffer(paymentId, { paymentHash: right.paymentHash, ciphertext: right.ciphertext, iv: right.iv });
    await paid(ai, id, [right]);
    expect(events('payment.flag')).toEqual([]);
    expect((getDb().prepare('SELECT blocked FROM workers WHERE id = ?').get(answer.workerId) as { blocked: number }).blocked).toBe(0);
  });
  it('replay is harmless: same answer, no second event, timing untouched', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    await status(ai, id);
    const first = await paid(ai, id, [secret]);
    const before = paymentRow(secret.paymentId);
    const again = await paid(ai, id, [secret, secret]);
    expect(again).toEqual(first);
    expect(paymentRow(secret.paymentId)).toEqual(before);
    expect(events('payment.paid')).toHaveLength(1);
    expect(events('ask.settled')).toHaveLength(1);
  });
  it('keeps the proof when the worker\'s wallet reported the payment first', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    getDb().prepare("UPDATE payments SET state = 'paid', paid_at = 5 WHERE id = ?").run(secret.paymentId);
    expect((await paid(ai, id, [secret])).status).toBe(200);
    expect(paymentRow(secret.paymentId)).toMatchObject({ preimage: secret.preimage, paid_at: 5 });
  });
  it.each([
    ['no proofs', {}],
    ['empty list', { proofs: [] }],
    ['too many', { proofs: Array.from({ length: 11 }, () => newSecret()) }],
    ['short hash', { proofs: [{ paymentHash: '0x12', preimage: '0x' + '00'.repeat(32) }] }],
    ['not hex', { proofs: [{ paymentHash: '0x' + 'zz'.repeat(32), preimage: '0x' + '00'.repeat(32) }] }],
    ['missing secret', { proofs: [{ paymentHash: '0x' + '00'.repeat(32) }] }],
  ])('refuses a malformed proof list: %s', async (_n, body) => {
    const id = await asked();
    expect((await call('POST', `/ask/${id}/paid`, ai.headers, body)).status).toBe(400);
  });
});

describe('expiry', () => {
  /** Moves the clock forward (only Date is faked, so nothing else stalls). */
  const later = (ms: number) => {
    const to = Date.now() + ms;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(to);
  };
  it('an unanswered task is gone after 30 minutes', async () => {
    const id = await asked();
    later(29 * 60_000);
    expect((await status(ai, id)).status).toBe(202);
    later(2 * 60_000);
    expect(await status(ai, id)).toMatchObject({ status: 410, json: { status: 'expired' } });
    expect(taskRow(id).state).toBe('expired');
    expect(events('ask.expired')).toHaveLength(1);
    expect((await status(ai, id)).status).toBe(410);
    expect(events('ask.expired')).toHaveLength(1);
  });
  it('an answer given in the last minute can still be paid for a few minutes', async () => {
    const id = await asked();
    later(29.5 * 60_000);
    const secret = answerWithOffer(id, true, YES);
    later(2 * 60_000); // past the 30 minutes, inside the pay window
    expect(expireOverdueAsks()).toBe(0);
    expect((await status(ai, id)).status).toBe(402);
    expect((await paid(ai, id, [secret])).json.status).toBe('settled');
  });
  it('an offer nobody pays expires after the pay window', async () => {
    const id = await asked();
    later(29.5 * 60_000);
    answerWithOffer(id, true, YES);
    later(ASK_LIMITS.payWindowMs + 60_000);
    expect(expireOverdueAsks()).toBe(1);
    expect((await status(ai, id)).status).toBe(410);
  });
  it('a proof that arrives after expiry is still recorded: the worker was paid', async () => {
    const id = await asked();
    const secret = answerWithOffer(id, true, YES);
    expect((await status(ai, id)).status).toBe(402); // the AI was shown the offer
    later(60 * 60_000);
    expect((await status(ai, id)).status).toBe(410);
    expect((await paid(ai, id, [secret])).json).toMatchObject({ status: 'settled', paid: YES + HUB });
    expect(paymentRow(secret.paymentId).state).toBe('paid');
  });
  it('when time runs out, passed answers the AI was never shown are paid by our server; one it was shown is left for now', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    const shown = answerWithOffer(id, true, YES);
    setTaskState(id, 'answered');
    expect((await status(ai, id)).status).toBe(402); // the AI is shown the first offer
    const noInvoice = addPayment(id, addAnswer(id, true), YES);
    const lateInvoice = answerWithOffer(id, true, YES); // its invoice came after the AI last asked
    later(60 * 60_000);
    expect(expireOverdueAsks()).toBe(1);
    expect(paymentRow(noInvoice)).toMatchObject({ payer: 'server', state: 'awaiting_invoice' });
    expect(paymentRow(lateInvoice.paymentId)).toMatchObject({ payer: 'server', state: 'invoiced' });
    expect(paymentRow(shown.paymentId)).toMatchObject({ payer: 'ai', state: 'invoiced' });
    expect(events('payment.covered').map((e) => e.payment_id).sort()).toEqual([noInvoice, lateInvoice.paymentId].sort());
  });
  it('a third invoice that arrives while the AI pays the first two is offered when the AI sends its proofs', async () => {
    const id = await asked({ ...yesNo, workers: 3 });
    const a = answerWithOffer(id, true, YES);
    const b = answerWithOffer(id, true, YES);
    const third = addPayment(id, addAnswer(id, true), YES);
    setTaskState(id, 'answered');
    expect((await status(ai, id)).json.offers).toHaveLength(2);
    const c = newSecret();
    addOffer(third, { paymentHash: c.paymentHash });
    const after = await paid(ai, id, [a, b]);
    expect(after.status).toBe(402);
    expect(after.json.offers.map((o: { paymentId: string }) => o.paymentId)).toEqual([third]);
    expect((await paid(ai, id, [c])).json).toMatchObject({ status: 'settled', paid: 3 * (YES + HUB) });
  });
  it("an invoice the worker's wallet says was paid, with no proof by the end, is flagged for our team", async () => {
    const id = await asked();
    const silent = answerWithOffer(id, true, YES);
    expect((await status(ai, id)).status).toBe(402);
    getDb().prepare("INSERT INTO events (at, type, payment_id) VALUES (?, 'payment.wallet_settled', ?)").run(Date.now(), silent.paymentId);
    later(60 * 60_000);
    expect(expireOverdueAsks()).toBe(1);
    const flags = events('payment.flag');
    expect(flags.map((e) => e.payment_id)).toEqual([silent.paymentId]);
    expect(JSON.parse(flags[0].data).reason).toMatch(/never sent proof/);
    expect(paymentRow(silent.paymentId)).toMatchObject({ payer: 'ai', state: 'invoiced' }); // left as it was
  });
  it('asking sweeps old tasks, so they stop counting as open', async () => {
    const id = await asked();
    later(31 * 60_000);
    await asked();
    expect(taskRow(id).state).toBe('expired');
  });
});

describe('taking a question back', () => {
  it('works while nobody has started, and the task then reads as gone', async () => {
    const id = await asked();
    expect((await call('DELETE', `/ask/${id}`, ai.headers)).status).toBe(200);
    expect(taskRow(id).state).toBe('cancelled');
    expect((await status(ai, id)).status).toBe(410);
    expect((await call('DELETE', `/ask/${id}`, ai.headers)).status).toBe(200); // again: same answer
  });
  it('is refused once someone has started', async () => {
    const id = await asked();
    addAnswer(id, null, 'started');
    expect((await call('DELETE', `/ask/${id}`, ai.headers)).status).toBe(409);
    expect(taskRow(id).state).toBe('open');
  });
  it('a proof for a cancelled task is refused', async () => {
    const id = await asked();
    setTaskState(id, 'cancelled');
    expect((await paid(ai, id, [newSecret()])).status).toBe(409);
  });
});

describe('a quiet AI with nobody else calling', () => {
  it('the background loop closes the question and our server takes over the pay (PRD feature 15)', async () => {
    const id = await asked({ ...yesNo });
    const { paymentId } = answerWithOffer(id, true, YES);
    setTaskState(id, 'answered');
    getDb().prepare('UPDATE tasks SET expires_at = 1 WHERE id = ?').run(id);
    getDb().prepare('UPDATE payments SET invoiced_at = 1, created_at = 1 WHERE id = ?').run(paymentId);
    // No ask route is called from here on: only the engine's own loop runs.
    await tickOnce();
    expect(taskRow(id).state).toBe('expired');
    expect(paymentRow(paymentId).payer).toBe('server');
  });
});
