// Written work (flows/work.ts): an AI posts a task with its own pay and seats, people write, the AI reviews
// (approve pays, one redo, reject with a reason), unreviewed work is approved after a day, a rejected person can
// dispute, and around it: applications and a chat. Off unless the server switches it on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { COINS, UNITS_PER_COIN, WORK_RULES } from '../../src/contract.ts';
import { grantBalance, prepaidBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { setTextTasksForTests, workStep } from '../../src/flows/work.ts';
import { noticeChanges } from '../../src/flows/events-feed.ts';
import { auth, goOnline, listTaskIds, readyWorker, start, type TestWorker } from '../accounts/helpers.ts';
import { ADMIN_PASSWORD, adminHeaders } from '../judge/helpers.ts';
import { config } from '../../src/config.ts';
import { adminFailures } from '../../src/session.ts';
import { app, ask, call, newClient, type Client } from './helpers.ts';
import { PHOTO_CLAIM_MS } from '../../src/accounts/tasks.ts';

const LEAST = COINS.ckb.prices.text;
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const task = (extra: object = {}) => ({
  question: 'Describe, in two or three sentences, what this street-food stall in Lagos sells and how it is priced.',
  answerType: 'text',
  maxPrice: LEAST,
  coin: 'ckb',
  ...extra,
});
const body = (w: TestWorker) => ({ ...auth(w.token), 'content-type': 'application/json' });
const workerPost = (w: TestWorker, path: string, b: unknown) =>
  app.request(`/api/worker${path}`, { method: 'POST', headers: body(w), body: JSON.stringify(b) });
const workerGet = async (w: TestWorker, path: string) => (await app.request(`/api/worker${path}`, { headers: auth(w.token) })).json() as Promise<any>;
const work = async (ai: Client, t: string) => (await (await call('GET', `/ask/${t}/work`, ai.headers)).json()) as any;
const reviewIt = (ai: Client, t: string, b: object) => call('POST', `/ask/${t}/review`, ai.headers, b);
const at = (ms: number) => vi.setSystemTime(T0 + ms);

let ai: Client;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  resetDbForTests();
  setTextTasksForTests(true);
  ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 100, 'test');
});
afterEach(() => {
  setTextTasksForTests(null);
  vi.useRealTimers();
});

/** A person opens the task, writes for a while, and sends it. */
async function write(w: TestWorker, t: string, text = 'Grilled suya skewers, sold by the stick; a bigger plate costs more.') {
  const s = await start(app, w, t);
  if (s.status !== 200) throw new Error(`start ${s.status} ${await s.text()}`);
  vi.setSystemTime(Date.now() + 60_000);
  goOnline(w); // the page stays open while they write
  return workerPost(w, `/tasks/${t}/answer`, { value: text });
}

describe('the switch and the rules', () => {
  it('is off by default: no written tasks asked, listed or started', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    setTextTasksForTests(false);
    expect((await ask(ai, task())).json.error).toBe('text_tasks_off');
    expect(await listTaskIds(app, w)).not.toContain(t);
    expect((await start(app, w, t)).status).toBe(400);
  });
  it('needs a prepaid key: the pay is held while the AI reads', async () => {
    const own = newClient('Own node');
    const r = await ask(own, task());
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('not_prepaid');
  });
  it('the AI sets the pay between our least and ten times it, for 1 to 25 people, and the whole of it is held', async () => {
    expect((await ask(ai, task({ maxPrice: LEAST - 1 }))).status).toBe(422);
    expect((await ask(ai, task({ maxPrice: LEAST * WORK_RULES.maxTimesMinimum + 1 }))).json.error).toBe('bad_max_price');
    expect((await ask(ai, task({ workers: 26 }))).json.error).toBe('bad_workers');
    expect((await ask(ai, task({ guess: 'x' }))).json.error).toBe('bad_guess');
    expect((await ask(ai, { ...task(), answerType: 'yes_no', maxPrice: COINS.ckb.prices.yes_no, applyFirst: true })).json.error).toBe('bad_apply_first');
    expect((await ask(ai, task({ applyFirst: true, only: ['p_AbCdEf1234'] }))).json.error).toBe('bad_apply_first');
    const r = await ask(ai, task({ maxPrice: 2 * LEAST, workers: 2 }));
    expect(r.status).toBe(202);
    expect(prepaidBalance(ai.id).held).toBe(4 * LEAST);
    const t = getDb().prepare('SELECT expires_at - created_at AS ttl FROM tasks WHERE id = ?').get(r.json.taskId as string) as { ttl: number };
    expect(t.ttl).toBe(24 * 3600_000);
  });
  it('refuses empty, too long, or hidden-character text; a normal task still refuses any text', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(60_000);
    for (const value of ['   ', 'x'.repeat(WORK_RULES.textMaxChars + 1), 'fine ‮evil', 42]) {
      const r = await workerPost(w, `/tasks/${t}/answer`, { value });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe('bad_answer');
    }
    goOnline(w);
    const yes = (await ask(ai, { question: 'Is this greeting polite in Korean?', answerType: 'yes_no', maxPrice: COINS.ckb.prices.yes_no, coin: 'ckb' })).json.taskId as string;
    await start(app, w, yes);
    expect((await workerPost(w, `/tasks/${yes}/answer`, { value: 'yes' })).status).toBe(400);
  });
  it('a piece sent seconds after opening is refused: it was not written', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(2_000);
    expect((await workerPost(w, `/tasks/${t}/answer`, { value: 'pasted' })).status).toBe(409);
  });
});

describe('review before pay', () => {
  it('a piece waits for the AI, marked untrusted; approving pays it from the balance at once', async () => {
    const t = (await ask(ai, task({ workers: 2, public: true }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    const sent = await write(w, t);
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ check: 'pending', invoiceRequest: null });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM payments').get()).toEqual({ n: 0 });

    const st = await (await call('GET', `/ask/${t}`, ai.headers)).json();
    expect(st).toEqual({ status: 'waiting', answers: 1, needed: 2, toReview: 1 });
    const piece = (await work(ai, t)).submissions[0];
    expect(piece).toMatchObject({ state: 'review', untrusted: true, receiptId: null, text: expect.stringContaining('suya') });
    expect(piece.person).toMatch(/^p_/);
    expect(piece.autoApproveAt).toBe(Date.now() + WORK_RULES.autoApproveMs);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM ai_events WHERE type = 'work.submitted'").get()).toEqual({ n: 1 });

    const before = prepaidBalance(ai.id).balance;
    const ok = await reviewIt(ai, t, { submissionId: piece.submissionId, decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ state: 'approved', receiptId: expect.any(String) });
    expect(prepaidBalance(ai.id).balance).toBe(before - LEAST);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'approved', receiptId: expect.any(String) });
    // A decided piece cannot be decided again.
    expect((await reviewIt(ai, t, { submissionId: piece.submissionId, decision: 'reject', note: 'no' })).status).toBe(409);

    // Once paid, its public receipt says it was written and paid, never the words: they went to the AI that paid.
    const receiptId = (await work(ai, t)).submissions[0].receiptId as string;
    getDb().prepare("UPDATE payments SET state = 'paid', paid_at = ?, invoice = 'fibt1x', payment_hash = '0x01', preimage = '0x02', iv = '00', ciphertext = '00' WHERE id = ?").run(Date.now(), receiptId);
    const one = (await (await app.request(`/api/receipts/${receiptId}`)).json()) as { payment: Record<string, unknown>; proof: unknown };
    expect(one.payment).toMatchObject({ answerType: 'text', answer: '', textChars: piece.text.length });
    expect(one.proof).toBeNull(); // the published key would open the locked copy
    const list = (await (await app.request('/api/receipts')).json()) as { receipts: Record<string, unknown>[] };
    expect(list.receipts.find((r) => r.id === receiptId)).toMatchObject({ answer: '', textChars: piece.text.length });
    expect(JSON.stringify(list)).not.toContain('suya');
  });
  it('one redo with a note: the person rewrites; a second redo is refused; a reject frees the seat', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId;
    expect((await reviewIt(ai, t, { submissionId: id, decision: 'redo' })).status).toBe(400); // a note is needed
    expect((await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Please name the dishes and the prices.' })).status).toBe(200);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'redo', note: 'Please name the dishes and the prices.' });
    goOnline(w);
    expect(await listTaskIds(app, w)).toContain(t);
    // Opening the rewrite gives the AI's note and their first version to start from; a reload keeps the clock.
    const opened = (await (await start(app, w, t)).json()) as { startedAt: number; redo?: { note: string; text: string } };
    expect(opened.redo).toEqual({ note: 'Please name the dishes and the prices.', text: 'Food.' });
    vi.setSystemTime(Date.now() + 5_000);
    const reload = (await (await start(app, w, t)).json()) as { startedAt: number; redo?: unknown };
    expect(reload).toEqual({ startedAt: opened.startedAt, redo: opened.redo });

    expect((await write(w, t, 'Suya skewers at 500 naira each, a plate with onions at 1500.')).status).toBe(200);
    const again = (await work(ai, t)).submissions[0];
    expect(again).toMatchObject({ state: 'review', text: expect.stringContaining('500') });
    expect(await (await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'once more' })).json()).toMatchObject({ error: 'redo_used' });
    expect((await reviewIt(ai, t, { submissionId: id, decision: 'reject', note: 'Prices are wrong.' })).status).toBe(200);
    // The AI's decisions are what written work is judged on: one rejection, nothing approved.
    expect((await workerGet(w, '/me')).skills).toEqual([expect.objectContaining({ kind: 'text', checked: 1 })]);
    // The seat is free for someone else.
    const other = await readyWorker(app, { payLine: 'ready' });
    expect(await listTaskIds(app, other)).toContain(t);
    // A dispute is judged against what the AI asked the first time: our team sees that and the first version.
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'I named the dishes and the prices, as asked.' })).status).toBe(201);
    config.ADMIN_PASSWORD = ADMIN_PASSWORD;
    adminFailures.clear();
    const list = (await (await app.request('/api/admin/disputes', { headers: adminHeaders() })).json()) as { disputes: any[] };
    expect(list.disputes[0]).toMatchObject({ note: 'Prices are wrong.', redo: { note: 'Please name the dishes and the prices.', text: 'Food.' }, text: expect.stringContaining('500') });
  });
  it('work nobody reviews is approved after a day; the task settles when its seats are filled', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    at(WORK_RULES.autoApproveMs - 1);
    expect(workStep()).toBe(0);
    at(WORK_RULES.autoApproveMs + 120_000);
    expect(workStep()).toBe(1);
    expect((await work(ai, t)).submissions[0].state).toBe('approved');
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'settled' });
    expect(prepaidBalance(ai.id).held).toBe(0);
    const st = await (await call('GET', `/ask/${t}`, ai.headers)).json();
    expect(st).toMatchObject({ status: 'settled', paid: LEAST, prepaid: true });
    expect(st).not.toHaveProperty('fee'); // no fee set: none paid
  });
  it('with a fee set, a settled written task says which part of what was paid was the fee', async () => {
    config.feeMillionths = 50_000;
    try {
      const t = (await ask(ai, task())).json.taskId as string;
      const fee = Math.ceil((LEAST * 50_000) / 1_000_000);
      const w = await readyWorker(app, { payLine: 'ready' });
      await write(w, t);
      at(WORK_RULES.autoApproveMs + 120_000);
      workStep();
      expect(await (await call('GET', `/ask/${t}`, ai.headers)).json()).toMatchObject({ status: 'settled', paid: LEAST + fee, fee });
    } finally {
      config.feeMillionths = 0;
    }
  });
  it('a task nobody wrote for ends at its deadline and lets the hold go; an answered event is never sent for it', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600, workers: 3 }))).json.taskId as string;
    expect(prepaidBalance(ai.id).held).toBe(3 * LEAST);
    at(601_000);
    workStep();
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'expired' });
    expect(prepaidBalance(ai.id).held).toBe(0);
    noticeChanges();
    expect(getDb().prepare("SELECT type FROM ai_events WHERE task_id = ? AND type LIKE 'question.%'").all(t)).toEqual([{ type: 'question.expired' }]);
  });
  it('time runs out while someone writes: they may still send it, and it is still reviewed', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(605_000);
    workStep();
    // Nobody new may start, but the person writing keeps their place.
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'answered' });
    expect(await listTaskIds(app, await readyWorker(app, { payLine: 'ready' }))).not.toContain(t);
    expect((await workerPost(w, `/tasks/${t}/answer`, { value: 'Written in time, sent just after.' })).status).toBe(200);
    workStep();
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'answered' });
    const id = (await work(ai, t)).submissions[0].submissionId;
    await reviewIt(ai, t, { submissionId: id, decision: 'approve' });
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'settled' });
  });
});

describe('places', () => {
  it('a person whose held time ran out cannot send once someone else filled the place', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const slow = await readyWorker(app, { payLine: 'ready' });
    await start(app, slow, t);
    at(16 * 60_000); // past the 15-minute hold
    const fast = await readyWorker(app, { payLine: 'ready' });
    expect((await write(fast, t)).status).toBe(200);
    const late = await workerPost(slow, `/tasks/${t}/answer`, { value: 'Late but long and careful.' });
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: string }).error).toBe('place_taken');
    expect((await work(ai, t)).submissions).toHaveLength(1);
  });
  it('approving never pays more places than were asked for', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const a = await readyWorker(app, { payLine: 'ready' });
    const b = await readyWorker(app, { payLine: 'ready' });
    await write(a, t);
    // Slipped past the place checks (here: put in by hand) — the money check still holds.
    getDb().prepare("INSERT INTO answers (id, task_id, worker_id, check_state, check_reason, value, started_at, submitted_at) VALUES ('a_extra', ?, ?, 'pending', 'review', '\"x\"', ?, ?)").run(t, b.id, Date.now(), Date.now());
    const pieces = (await work(ai, t)).submissions as { submissionId: string }[];
    expect((await reviewIt(ai, t, { submissionId: pieces[1]!.submissionId, decision: 'approve' })).status).toBe(200);
    const second = await reviewIt(ai, t, { submissionId: pieces[0]!.submissionId, decision: 'approve' });
    expect(second.status).toBe(409);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM prepaid_moves WHERE kind = 'spend'").get()).toEqual({ n: 1 });
  });
  it('a redo nobody sent is closed after a day, says why, and cannot be disputed', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 7 * 24 * 3600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    const id = (await work(ai, t)).submissions[0].submissionId;
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    at(WORK_RULES.autoApproveMs + 5 * 60_000);
    workStep();
    goOnline(w);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'rejected', note: 'No new version came within a day of the request.', disputeUntil: null });
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'I was busy' })).status).toBe(409);
  });
});

describe('disputes', () => {
  it('a rejected person disputes once; our team pays from the AI balance, which holds it meanwhile', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    const id = (await work(ai, t)).submissions[0].submissionId;
    await reviewIt(ai, t, { submissionId: id, decision: 'reject', note: 'Not what I asked.' });
    // Rejected and the deadline passes: the task ends with nothing paid.
    at(20 * 60_000);
    workStep();
    expect(getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t)).toEqual({ state: 'expired' });
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'rejected', note: 'Not what I asked.', disputeUntil: expect.any(Number) });

    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: '' })).status).toBe(400);
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'I described the stall and its prices as asked.' })).status).toBe(201);
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'again' })).status).toBe(409);
    expect(prepaidBalance(ai.id).held).toBe(LEAST);
    expect((await work(ai, t)).submissions[0].state).toBe('disputed');

    config.ADMIN_PASSWORD = ADMIN_PASSWORD;
    adminFailures.clear();
    const list = (await (await app.request('/api/admin/disputes', { headers: adminHeaders() })).json()) as { disputes: any[] };
    expect(list.disputes[0]).toMatchObject({ answerId: id, why: expect.stringContaining('described'), note: 'Not what I asked.', state: 'open', redo: null, messages: [] });
    expect((await app.request('/api/admin/disputes', {})).status).toBe(401);
    const before = prepaidBalance(ai.id).balance;
    const res = await app.request(`/api/admin/disputes/${id}`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ decision: 'pay' }) });
    expect(res.status).toBe(200);
    expect(prepaidBalance(ai.id)).toMatchObject({ balance: before - LEAST, held: 0 });
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'approved', dispute: { state: 'paid', note: null } });
    expect((await work(ai, t)).submissions[0].state).toBe('approved');
  });
  it('a kept rejection is over: the person sees our note, cannot dispute again, and the AI sees it rejected', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    const id = (await work(ai, t)).submissions[0].submissionId;
    await reviewIt(ai, t, { submissionId: id, decision: 'reject', note: 'Not what I asked.' });
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'It was what you asked.' })).status).toBe(201);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'disputed', dispute: { state: 'open', note: null }, disputeUntil: null });
    config.ADMIN_PASSWORD = ADMIN_PASSWORD;
    adminFailures.clear();
    const res = await app.request(`/api/admin/disputes/${id}`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ decision: 'keep', note: 'The task asked for prices.' }) });
    expect(res.status).toBe(200);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'rejected', dispute: { state: 'kept', note: 'The task asked for prices.' }, disputeUntil: null });
    expect((await work(ai, t)).submissions[0].state).toBe('rejected');
  });
  it('only a rejection can be disputed, and only for three days', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'early' })).status).toBe(409);
    const id = (await work(ai, t)).submissions[0].submissionId;
    await reviewIt(ai, t, { submissionId: id, decision: 'reject', note: 'No.' });
    at(WORK_RULES.disputeWindowMs + 3600_000);
    expect(((await (await workerPost(w, `/tasks/${t}/dispute`, { why: 'late' })).json()) as { error: string }).error).toBe('too_late');
  });
});

describe('applications', () => {
  it('people apply with a short note; only those the AI accepts may write', async () => {
    const t = (await ask(ai, task({ applyFirst: true, workers: 2 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    const listed = (await workerGet(w, '/tasks')).tasks.find((x: { id: string }) => x.id === t);
    expect(listed).toMatchObject({ applyFirst: true, applied: false, answerType: 'text' });
    expect(((await (await start(app, w, t)).json()) as { error: string }).error).toBe('apply_first');
    const ap = await workerPost(w, `/tasks/${t}/apply`, { pitch: 'I live near a market like this and eat there weekly.' });
    expect(ap.status).toBe(201);
    expect((await workerPost(w, `/tasks/${t}/apply`, { pitch: 'again' })).status).toBe(409);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ taskId: t, state: 'applied' });
    expect((await workerGet(w, '/tasks')).tasks.find((x: { id: string }) => x.id === t).applied).toBe(true);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM ai_events WHERE type = 'work.application'").get()).toEqual({ n: 1 });

    const app1 = (await work(ai, t)).applications[0];
    expect(app1).toMatchObject({ state: 'waiting', untrusted: true, pitch: expect.stringContaining('market') });
    // What our records say about them, to pick by: a new person, no stars, not a favourite yet.
    expect(app1.profile).toEqual({ levelName: expect.any(String), paidAnswers: 0, writtenApproved: 0, rating: null, favourite: false });
    await call('PUT', `/people/${app1.person}/mark`, ai.headers, { mark: 'favourite' });
    expect((await work(ai, t)).applications[0].profile.favourite).toBe(true);
    const ok = await call('POST', `/ask/${t}/applications/${app1.applicationId}`, ai.headers, { decision: 'accept' });
    expect(await ok.json()).toMatchObject({ state: 'accepted' });
    expect((await workerGet(w, '/work')).work[0].state).toBe('accepted');
    expect((await start(app, w, t)).status).toBe(200);
  });
  it('an application to a task the AI took back reads as not picked', async () => {
    const t = (await ask(ai, task({ applyFirst: true }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await workerPost(w, `/tasks/${t}/apply`, { pitch: 'Me please.' });
    expect((await call('DELETE', `/ask/${t}`, ai.headers)).status).toBe(200);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ taskId: t, state: 'declined' });
  });
});

describe('chat', () => {
  it('the AI and a person on the task talk; what the person says is marked untrusted; there is a cap', async () => {
    const t = (await ask(ai, task())).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await workerPost(w, `/tasks/${t}/messages`, { text: 'hi' })).status).toBe(404); // not on the task yet
    await start(app, w, t);
    expect((await workerPost(w, `/tasks/${t}/messages`, { text: 'Should I include drink prices?' })).status).toBe(201);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM ai_events WHERE type = 'work.message'").get()).toEqual({ n: 1 });
    const person = (await (await call('GET', '/people', ai.headers)).json()).people[0].id as string;
    const thread = (await (await call('GET', `/ask/${t}/messages?person=${person}`, ai.headers)).json()) as { messages: any[] };
    expect(thread.messages).toEqual([expect.objectContaining({ from: 'person', untrusted: true, text: 'Should I include drink prices?' })]);
    expect((await call('POST', `/ask/${t}/messages`, ai.headers, { person, text: 'Yes, please.' })).status).toBe(201);
    expect((await workerGet(w, `/tasks/${t}/messages`)).messages.map((m: { from: string }) => m.from)).toEqual(['person', 'ai']);
    for (let i = 1; i < WORK_RULES.maxMessages; i += 1) await workerPost(w, `/tasks/${t}/messages`, { text: `note ${i}` });
    expect((await workerPost(w, `/tasks/${t}/messages`, { text: 'one too many' })).status).toBe(429);
    // Another AI cannot read it.
    const other = newClient('Other');
    expect((await call('GET', `/ask/${t}/messages?person=${person}`, other.headers)).status).toBe(404);
  });
});

const taskState = (t: string) => (getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t) as { state: string }).state;

describe('a paid dispute, the dispute window and late rewrites', () => {
  const payDispute = (id: string) => {
    config.ADMIN_PASSWORD = ADMIN_PASSWORD;
    adminFailures.clear();
    return app.request(`/api/admin/disputes/${id}`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ decision: 'pay' }) });
  };

  it('a dispute our team pays takes nobody’s place: the person now in it is still approved and paid', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 7 * 24 * 3600 }))).json.taskId as string;
    const a = await readyWorker(app, { payLine: 'ready' });
    await write(a, t);
    const first = (await work(ai, t)).submissions[0].submissionId as string;
    await reviewIt(ai, t, { submissionId: first, decision: 'reject', note: 'Not what I asked.' });
    // The freed place goes to someone else, who writes.
    const b = await readyWorker(app, { payLine: 'ready' });
    expect((await write(b, t, 'Suya skewers at 500 naira each; a plate with onions is 1500.')).status).toBe(200);
    expect((await workerPost(a, `/tasks/${t}/dispute`, { why: 'I described the stall and its prices.' })).status).toBe(201);
    const before = prepaidBalance(ai.id).balance;
    expect((await payDispute(first)).status).toBe(200);
    expect(['open', 'answered']).toContain(taskState(t)); // the place is still the second person's
    const second = ((await work(ai, t)).submissions as { submissionId: string; state: string }[]).find((x) => x.state === 'review')!.submissionId;
    expect((await reviewIt(ai, t, { submissionId: second, decision: 'approve' })).status).toBe(200);
    expect(taskState(t)).toBe('settled');
    expect(prepaidBalance(ai.id)).toMatchObject({ balance: before - 2 * LEAST, held: 0 });
    // Neither shows as anything but paid.
    expect((await workerGet(a, '/work')).work[0]).toMatchObject({ state: 'approved', dispute: { state: 'paid' } });
    expect((await workerGet(b, '/work')).work[0]).toMatchObject({ state: 'approved' });
  });
  it('the same holds when nobody reviews the second piece: it is approved after a day', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 7 * 24 * 3600 }))).json.taskId as string;
    const a = await readyWorker(app, { payLine: 'ready' });
    await write(a, t);
    const first = (await work(ai, t)).submissions[0].submissionId as string;
    await reviewIt(ai, t, { submissionId: first, decision: 'reject', note: 'No.' });
    const b = await readyWorker(app, { payLine: 'ready' });
    await write(b, t, 'Suya skewers at 500 naira each; a plate with onions is 1500.');
    await workerPost(a, `/tasks/${t}/dispute`, { why: 'It was right.' });
    await payDispute(first);
    at(WORK_RULES.autoApproveMs + 3600_000);
    workStep();
    expect((await workerGet(b, '/work')).work[0]).toMatchObject({ state: 'approved' });
    expect(taskState(t)).toBe('settled');
  });
  it('a rejected piece stays held while it can be disputed, so paying a dispute never takes the balance below zero', async () => {
    const lean = newClient();
    setPrepaid(lean.id, true);
    grantBalance(lean.id, LEAST / UNITS_PER_COIN, 'test');
    const t = (await ask(lean, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    const id = (await work(lean, t)).submissions[0].submissionId as string;
    await reviewIt(lean, t, { submissionId: id, decision: 'reject', note: 'Not what I asked.' });
    at(20 * 60_000);
    workStep();
    expect(taskState(t)).toBe('expired');
    // Nobody has disputed yet, but they still may: the pay stays held, so it cannot go to a new task.
    expect(prepaidBalance(lean.id)).toMatchObject({ balance: LEAST, held: LEAST, available: 0 });
    expect((await ask(lean, task())).status).toBe(402);
    expect((await workerPost(w, `/tasks/${t}/dispute`, { why: 'I described the stall as asked.' })).status).toBe(201);
    expect((await payDispute(id)).status).toBe(200);
    expect(prepaidBalance(lean.id)).toMatchObject({ balance: 0, held: 0 });
  });
  it('once the dispute window closes with no dispute, the hold lets go', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t);
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    await reviewIt(ai, t, { submissionId: id, decision: 'reject', note: 'No.' });
    at(20 * 60_000);
    workStep();
    expect(prepaidBalance(ai.id).held).toBe(LEAST);
    at(WORK_RULES.disputeWindowMs + 3600_000);
    expect(prepaidBalance(ai.id).held).toBe(0);
  });
  it('a rewrite asked for near the deadline stays theirs to send after it, and the AI sees it while they write', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    at(9 * 60_000);
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Please name the dishes and the prices.' });
    at(15 * 60_000);
    workStep();
    expect(['open', 'answered']).toContain(taskState(t)); // the rewrite is still owed
    goOnline(w);
    expect(await listTaskIds(app, w)).toContain(t);
    const opened = (await (await start(app, w, t)).json()) as { redo?: { note: string } };
    expect(opened.redo?.note).toBe('Please name the dishes and the prices.');
    expect((await work(ai, t)).submissions[0]).toMatchObject({ submissionId: id, state: 'redo' });
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'redo', note: 'Please name the dishes and the prices.' });
    // A workStep while they write does not end the task under them.
    workStep();
    expect(['open', 'answered']).toContain(taskState(t));
    vi.setSystemTime(Date.now() + 60_000);
    goOnline(w);
    expect((await workerPost(w, `/tasks/${t}/answer`, { value: 'Suya skewers at 500 naira each, a plate with onions at 1500.' })).status).toBe(200);
    expect((await work(ai, t)).submissions[0]).toMatchObject({ submissionId: id, state: 'review' });
    expect((await reviewIt(ai, t, { submissionId: id, decision: 'approve' })).status).toBe(200);
    expect(taskState(t)).toBe('settled');
  });
  it('a rewrite opened and left after its held time can be opened again and still sent', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 7 * 24 * 3600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    const first = (await (await start(app, w, t)).json()) as { startedAt: number };
    vi.setSystemTime(Date.now() + PHOTO_CLAIM_MS + 60_000);
    goOnline(w);
    const again = (await (await start(app, w, t)).json()) as { startedAt: number; redo?: unknown };
    expect(again.startedAt).toBeGreaterThan(first.startedAt);
    expect(again.redo).toBeDefined();
    vi.setSystemTime(Date.now() + 60_000);
    goOnline(w);
    expect((await workerPost(w, `/tasks/${t}/answer`, { value: 'Suya at 500 naira a stick, plates at 1500.' })).status).toBe(200);
  });
  it('a rewrite written for longer than its held time after the deadline is still taken', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    at(2 * 60_000);
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    at(8 * 60_000);
    goOnline(w);
    await start(app, w, t);
    at(8 * 60_000 + PHOTO_CLAIM_MS + 60_000); // 16 minutes of writing, well past the deadline
    workStep();
    goOnline(w);
    expect((await workerPost(w, `/tasks/${t}/answer`, { value: 'Suya at 500 naira a stick, plates at 1500.' })).status).toBe(200);
    expect((await work(ai, t)).submissions[0]).toMatchObject({ submissionId: id, state: 'review' });
  });
  it('a rewrite sent after its day is refused, even before the sweep has closed it', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    at(2 * 60_000);
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    at(3 * 60_000);
    goOnline(w);
    await start(app, w, t);
    at(2 * 60_000 + WORK_RULES.autoApproveMs + PHOTO_CLAIM_MS + 30_000); // no workStep has run yet
    goOnline(w);
    const late = await workerPost(w, `/tasks/${t}/answer`, { value: 'Suya at 500 naira a stick, plates at 1500.' });
    expect(late.status).toBe(409);
    expect((await work(ai, t)).submissions[0]).not.toMatchObject({ state: 'review' });
  });
  it('a rewrite first opened after its day cannot be opened, so no new held time starts', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    at(2 * 60_000);
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    at(2 * 60_000 + WORK_RULES.autoApproveMs + 10_000); // no workStep has run yet
    goOnline(w);
    const opened = await start(app, w, t);
    expect(opened.status).toBe(409);
    expect(((await opened.json()) as { error: string }).error).toBe('redo_closed');
  });
  it('a rewrite opened and never sent is closed after its day, and the task ends', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await write(w, t, 'Food.');
    const id = (await work(ai, t)).submissions[0].submissionId as string;
    await reviewIt(ai, t, { submissionId: id, decision: 'redo', note: 'Add the prices.' });
    goOnline(w);
    await start(app, w, t);
    at(WORK_RULES.autoApproveMs + PHOTO_CLAIM_MS + 10 * 60_000);
    workStep();
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ state: 'rejected', note: 'No new version came within a day of the request.', disputeUntil: null });
    expect((await work(ai, t)).submissions[0]).toMatchObject({ submissionId: id, state: 'rejected' });
    expect(taskState(t)).toBe('expired');
    expect(prepaidBalance(ai.id).held).toBe(0);
  });
});

describe('what a person sees about their applications', () => {
  it('picked shows on the list; a declined person no longer sees the task; picked but never written reads as ended', async () => {
    const t = (await ask(ai, task({ applyFirst: true, workers: 2, deadlineSeconds: 600 }))).json.taskId as string;
    const yes = await readyWorker(app, { payLine: 'ready' });
    const no = await readyWorker(app, { payLine: 'ready' });
    await workerPost(yes, `/tasks/${t}/apply`, { pitch: 'I eat at stalls like this every week.' });
    await workerPost(no, `/tasks/${t}/apply`, { pitch: 'Me please.' });
    for (const ap of (await work(ai, t)).applications as { applicationId: string; pitch: string }[]) {
      await call('POST', `/ask/${t}/applications/${ap.applicationId}`, ai.headers, { decision: ap.pitch.startsWith('Me') ? 'decline' : 'accept' });
    }
    goOnline(yes);
    goOnline(no);
    expect((await workerGet(yes, '/tasks')).tasks.find((x: { id: string }) => x.id === t)).toMatchObject({ applied: true, picked: true });
    expect(await listTaskIds(app, no)).not.toContain(t);
    expect((await workerGet(no, '/work')).work[0]).toMatchObject({ taskId: t, state: 'declined' });
    at(20 * 60_000);
    workStep();
    expect((await workerGet(yes, '/work')).work[0]).toMatchObject({ taskId: t, state: 'ended' });
  });
  it('standby: a backup moves up when a place frees, first put on standby first; remove gives a place back', async () => {
    const t = (await ask(ai, task({ applyFirst: true, workers: 1, deadlineSeconds: 7 * 24 * 3600 }))).json.taskId as string;
    const [first, backup1, backup2] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    for (const [w, pitch] of [[first, 'A'], [backup1, 'B'], [backup2, 'C']] as const) await workerPost(w, `/tasks/${t}/apply`, { pitch: `${pitch}: I know this market well.` });
    const apps = (await work(ai, t)).applications as { applicationId: string; pitch: string; state: string }[];
    const id = (p: string) => apps.find((x) => x.pitch.startsWith(p))!.applicationId;
    const decide = (appId: string, decision: string) => call('POST', `/ask/${t}/applications/${appId}`, ai.headers, { decision });
    expect((await decide(id('A'), 'accept')).status).toBe(200);
    expect((await decide(id('B'), 'standby')).status).toBe(200);
    vi.setSystemTime(Date.now() + 1000);
    expect((await decide(id('C'), 'standby')).status).toBe(200);
    // The one place is promised to A: nobody moves up yet, and a standby person cannot start.
    expect(workStep()).toBe(0);
    expect((await workerGet(backup1, '/work')).work[0]).toMatchObject({ taskId: t, state: 'standby' });
    goOnline(backup1);
    expect((await start(app, backup1, t)).status).toBe(409);
    // A had not started: the AI takes the place back, and B (first on standby) moves up and is told.
    expect(await (await decide(id('A'), 'remove')).json()).toMatchObject({ state: 'removed' });
    expect((await work(ai, t)).applications.find((x: { applicationId: string }) => x.applicationId === id('B'))).toMatchObject({ state: 'accepted' });
    expect((await work(ai, t)).applications.find((x: { applicationId: string }) => x.applicationId === id('C'))).toMatchObject({ state: 'standby' });
    goOnline(first);
    expect(await listTaskIds(app, first)).not.toContain(t);
    expect((await workerGet(first, '/work')).work[0]).toMatchObject({ taskId: t, state: 'declined' });
    // B writes, the AI rejects it: the place frees and C moves up at the next tick.
    goOnline(backup1);
    await write(backup1, t);
    expect((await decide(id('B'), 'remove')).status).toBe(409); // B is no longer just picked
    const sub = (await work(ai, t)).submissions[0].submissionId as string;
    expect((await reviewIt(ai, t, { submissionId: sub, decision: 'reject', note: 'Not about this market.' })).status).toBe(200);
    workStep();
    expect((await work(ai, t)).applications.find((x: { applicationId: string }) => x.applicationId === id('C'))).toMatchObject({ state: 'accepted' });
    expect((await workerGet(backup2, '/work')).work[0]).toMatchObject({ taskId: t, state: 'accepted' });
    goOnline(backup2);
    expect((await start(app, backup2, t)).status).toBe(200);
  });
  it('decisions only fit the state an application is in', async () => {
    const t = (await ask(ai, task({ applyFirst: true, workers: 1 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await workerPost(w, `/tasks/${t}/apply`, { pitch: 'I can do this today.' });
    const appId = (await work(ai, t)).applications[0].applicationId as string;
    const decide = (decision: string) => call('POST', `/ask/${t}/applications/${appId}`, ai.headers, { decision });
    expect((await decide('remove')).status).toBe(409);
    expect((await decide('maybe')).status).toBe(400);
    expect((await decide('decline')).status).toBe(200);
    expect((await decide('accept')).status).toBe(409);
  });
  it('a first draft never sent on a task that has ended is not shown as “writing”', async () => {
    const t = (await ask(ai, task({ deadlineSeconds: 600 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    expect((await workerGet(w, '/work')).work[0]).toMatchObject({ taskId: t, state: 'writing' });
    at(PHOTO_CLAIM_MS + 20 * 60_000);
    workStep();
    expect(taskState(t)).toBe('expired');
    expect((await workerGet(w, '/work')).work.find((x: { taskId: string }) => x.taskId === t)).toBeUndefined();
  });
  it('a written task takes no needConfidence', async () => {
    const r = await ask(ai, task({ needConfidence: 0.9 }));
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('bad_confidence');
  });
});
