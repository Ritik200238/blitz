// Jobs (accounts/job-spec.ts, flows/jobs.ts, flows/job-life.ts): written work with application questions, proof,
// bonuses, money paid back, timers and the AI's own messages, plus "paid while you work" (a shift paid at each
// check-in), and the AI pausing, changing and cancelling a job with a quote first. Everything a job can pay is
// held when it is posted; every extra is its own payment charged to the job.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jpeg from 'jpeg-js';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { COINS, hourlyLeast, JOB_RULES } from '../../src/contract.ts';
import { grantBalance, prepaidBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { setTextTasksForTests, workStep } from '../../src/flows/work.ts';
import { jobStep } from '../../src/flows/job-life.ts';
import { paymentView } from '../../src/accounts/views.ts';
import { auth, goOnline, listTaskIds, readyWorker, start, type TestWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient, type Client } from './helpers.ts';

const LEAST = COINS.ckb.prices.text;
const T0 = Date.UTC(2026, 11, 14, 9, 0, 0);
const at = (ms: number) => vi.setSystemTime(T0 + ms);
const MIN = 60_000;

const job = (spec: object, extra: object = {}) => ({
  question: 'Test the sign-up flow of our recipe site on a phone and tell us where you got stuck.',
  answerType: 'text',
  maxPrice: LEAST,
  coin: 'ckb',
  job: spec,
  ...extra,
});
const hdr = (w: TestWorker) => ({ ...auth(w.token), 'content-type': 'application/json' });
const wPost = (w: TestWorker, path: string, b: unknown = {}) => app.request(`/api/worker${path}`, { method: 'POST', headers: hdr(w), body: JSON.stringify(b) });
const wGet = async (w: TestWorker, path: string) => (await app.request(`/api/worker${path}`, { headers: auth(w.token) })).json() as Promise<any>;
const aiJson = async (method: string, path: string, ai: Client, b?: unknown) => {
  const r = await call(method, path, ai.headers, b);
  return { status: r.status, json: (await r.json()) as any };
};
const payments = () => getDb().prepare('SELECT amount, task_id FROM payments ORDER BY created_at, rowid').all() as { amount: number; task_id: string }[];

let seed = 7;
function photoBytes(): Uint8Array {
  const width = 320;
  const height = 240;
  const px = new Uint8Array(width * height * 4);
  let s = seed++ * 2654435761;
  const rand = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;
  for (let by = 0; by < height; by += 20) for (let bx = 0; bx < width; bx += 20) {
    const v = rand();
    for (let y = by; y < by + 20; y++) for (let x = bx; x < bx + 20; x++) {
      const p = (y * width + x) * 4;
      px[p] = v; px[p + 1] = (v * 7) & 0xff; px[p + 2] = 255 - v; px[p + 3] = 255;
    }
  }
  return jpeg.encode({ data: px, width, height }, 85).data;
}
async function upload(w: TestWorker, taskId: string): Promise<string> {
  const r = await app.request(`/api/worker/tasks/${taskId}/photo`, {
    method: 'POST',
    headers: { ...auth(w.token), 'content-type': 'image/jpeg', 'x-photo-taken-at': String(Date.now()) },
    body: photoBytes() as unknown as BodyInit,
  });
  const j = (await r.json()) as { photoId?: string; error?: string };
  if (!j.photoId) throw new Error(`upload ${r.status} ${JSON.stringify(j)}`);
  return j.photoId;
}

let ai: Client;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  resetDbForTests();
  setTextTasksForTests(true);
  ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 1000, 'test');
});
afterEach(() => {
  setTextTasksForTests(null);
  vi.useRealTimers();
});

describe('posting a job', () => {
  it('holds everything it can pay: base, every bonus at its most, and expenses, for every place', async () => {
    const spec = { bonuses: [{ title: 'Found a real bug', condition: 'A bug we can repeat', amount: 100_000_000, maxUnits: 3 }], expensesMax: 200_000_000 };
    const preview = await ask(ai, job(spec, { workers: 2, dryRun: true }));
    expect(preview.status).toBe(200);
    const most = LEAST + 300_000_000 + 200_000_000;
    expect(preview.json).toMatchObject({ maxCost: 2 * most, minCost: 2 * LEAST, job: { mostPerPerson: most, held: 2 * most } });
    const r = await ask(ai, job(spec, { workers: 2 }));
    expect(r.status).toBe(202);
    expect(prepaidBalance(ai.id).held).toBe(2 * most);
  });
  it('a ready product sets itself up from its name; what the AI sends itself wins', async () => {
    const listedJob = async (spec: object, maxPrice = 1_000_000_000) => {
      const r = await ask(ai, job(spec, { maxPrice }));
      expect(r.status, JSON.stringify(r.json)).toBe(202);
      return JSON.parse((getDb().prepare('SELECT job FROM tasks WHERE id = ?').get(r.json.taskId) as { job: string }).job);
    };
    expect(await listedJob({ preset: 'photo_collection' })).toMatchObject({ preset: 'photo_collection', proof: { photos: { min: 3, max: 10 } } });
    // In-person is paid by the hour with photos, so its price is per hour (hourlyLeast).
    expect(await listedJob({ preset: 'in_person' }, hourlyLeast(COINS.ckb, true))).toMatchObject({ pay: { type: 'hourly', hours: 1, checkInMinutes: 15 } });
    expect(await listedJob({ preset: 'site_test' })).toMatchObject({ proof: { link: true, questions: [{ id: 'worked' }, { id: 'stuck', required: false }] } });
    expect(await listedJob({ preset: 'hand_rewrite' })).toMatchObject({ pay: { type: 'fixed' }, sendWithinMinutes: 120 });
    // The AI's own choices win over the ready product's.
    const own = await listedJob({ preset: 'photo_collection', proof: { photos: { min: 1, max: 2 } } });
    expect(own.proof).toEqual({ photos: { min: 1, max: 2 } });
    const fixed = await listedJob({ preset: 'in_person', pay: { type: 'fixed' } });
    expect(fixed.pay).toEqual({ type: 'fixed' });
  });
  it('refuses a job that is not right, in plain words', async () => {
    for (const [spec, extra] of [
      [{ preset: 'panel_vote' }, {}],
      [{ unknown: 1 }, {}],
      [{ bonuses: [{ title: 'x', condition: 'y', amount: 0 }] }, {}],
      [{ applyQuestions: [{ label: 'Which phone do you use?', type: 'text' }] }, { only: ['p_AbCdEf1234'] }],
      [{ pay: { type: 'hourly', hours: JOB_RULES.maxHours + 1, checkInMinutes: 15 } }, {}],
      [{ pay: { type: 'hourly', hours: 1, checkInMinutes: 15 }, sendWithinMinutes: 30 }, {}],
    ] as [object, object][]) {
      const r = await ask(ai, job(spec, extra));
      expect(r.status, JSON.stringify(spec)).toBe(400);
      expect(r.json).toMatchObject({ error: 'bad_job', retry: 'after_fix', fix: expect.any(String) });
    }
    // A job is written work.
    expect((await ask(ai, { question: 'Is this café open?', answerType: 'yes_no', maxPrice: COINS.ckb.prices.yes_no, coin: 'ckb', job: {} })).status).toBe(400);
  });
  it('shows people the job on the list, never its private part until they start it', async () => {
    const t = (await ask(ai, job({ privateContext: 'Test account: demo / pass-1234', proof: { link: true } }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    const listed = (await wGet(w, '/tasks')).tasks.find((x: any) => x.id === t);
    expect(listed.job).toMatchObject({ proof: { link: true }, mostPerPerson: LEAST, paused: false });
    expect(JSON.stringify(listed)).not.toContain('pass-1234');
    const s = await start(app, w, t);
    expect(await s.json()).toMatchObject({ privateContext: 'Test account: demo / pass-1234' });
  });
});

describe("applying with questions, and the AI's own messages", () => {
  it('asks the questions, shows the answers to the AI, and sends its message on accept', async () => {
    const t = (await ask(ai, job({
      applyQuestions: [
        { id: 'phone', label: 'Which phone do you use?', type: 'choice', options: ['iPhone', 'Android'] },
        { id: 'before', label: 'Have you tested sites before?', type: 'yes_no' },
      ],
      messages: { onAccepted: 'Welcome aboard. The test account is in the job.' },
    }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await (await wPost(w, `/tasks/${t}/apply`, { answers: { phone: 1 } })).json()).error).toBe('bad_answers');
    expect((await (await wPost(w, `/tasks/${t}/apply`, { answers: { phone: 5, before: true } })).json()).error).toBe('bad_answers');
    expect((await wPost(w, `/tasks/${t}/apply`, { answers: { phone: 1, before: true } })).status).toBe(201);
    const apps = (await aiJson('GET', `/ask/${t}/work`, ai)).json.applications;
    expect(apps[0]).toMatchObject({ answers: { phone: 1, before: true }, untrusted: true });
    expect((await aiJson('POST', `/ask/${t}/applications/${apps[0].applicationId}`, ai, { decision: 'accept' })).status).toBe(200);
    const thread = (await wGet(w, `/tasks/${t}/messages`)).messages;
    expect(thread.at(-1)).toMatchObject({ from: 'ai', text: 'Welcome aboard. The test account is in the job.' });
  });
});

describe('proof, bonuses and review', () => {
  it('checks the proof against the job, and approving pays the piece and each bonus at once', async () => {
    const spec = {
      proof: { link: true, checklist: [{ id: 'signup', title: 'Sign up' }, { id: 'recipe', title: 'Save a recipe' }] },
      bonuses: [{ id: 'bug', title: 'Real bug', condition: 'A bug we can repeat', amount: 50_000_000, maxUnits: 3 }],
      reviewHours: 2,
    };
    const t = (await ask(ai, job(spec))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(3 * MIN);
    goOnline(w);
    const send = (proof: object) => wPost(w, `/tasks/${t}/answer`, { value: 'Sign-up froze on the e-mail step twice.', proof });
    expect((await (await send({ checklist: { signup: { done: true }, recipe: { done: false } } })).json()).error).toBe('bad_job_proof'); // no link
    expect((await (await send({ link: 'ftp://x', checklist: { signup: { done: true }, recipe: { done: true } } })).json()).error).toBe('bad_job_proof');
    expect((await (await send({ link: 'https://rec.example/v1', checklist: { signup: { done: true } } })).json()).error).toBe('bad_job_proof'); // step missing
    expect((await (await send({ link: 'https://rec.example/v1', checklist: { signup: { done: true }, recipe: { done: true } }, bonusClaims: { bug: 9 } })).json()).error).toBe('bad_job_proof');
    const ok = await send({ link: 'https://rec.example/v1', checklist: { signup: { done: true }, recipe: { done: false, note: 'Save button did nothing' } }, bonusClaims: { bug: 2 } });
    expect(ok.status).toBe(200);

    const piece = (await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0];
    expect(piece).toMatchObject({ autoApproveAt: Date.now() + 2 * 3600_000, proof: { link: 'https://rec.example/v1', bonusClaims: { bug: 2 }, checklist: { recipe: { done: false, note: 'Save button did nothing' } } } });
    expect((await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: piece.submissionId, decision: 'approve', bonuses: { nope: 1 } })).json.error).toBe('bad_bonuses');
    const before = prepaidBalance(ai.id).balance;
    // The AI pays one of the two bugs claimed.
    expect((await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: piece.submissionId, decision: 'approve', bonuses: { bug: 1 } })).status).toBe(200);
    expect(payments().map((p) => p.amount).sort()).toEqual([50_000_000, LEAST].sort());
    expect(prepaidBalance(ai.id).balance).toBe(before - LEAST - 50_000_000);
    // The job is done: nothing stays held.
    expect(prepaidBalance(ai.id).held).toBe(0);
  });
  it('a job with no review in its own time is approved by itself, bonuses as claimed', async () => {
    const t = (await ask(ai, job({ reviewHours: 1, bonuses: [{ id: 'b', title: 'Extra', condition: 'Went further', amount: 10_000_000 }] }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(2 * MIN);
    goOnline(w);
    expect((await wPost(w, `/tasks/${t}/answer`, { value: 'All fine on a small Android phone.', proof: { bonusClaims: { b: 1 } } })).status).toBe(200);
    const { workStep } = await import('../../src/flows/work.ts');
    at(2 * MIN + 59 * MIN);
    workStep();
    expect(payments()).toHaveLength(0);
    at(2 * MIN + 61 * MIN);
    workStep();
    expect(payments().map((p) => p.amount).sort()).toEqual([10_000_000, LEAST].sort());
  });
});

describe('paid while you work', () => {
  const PER_HOUR = hourlyLeast(COINS.ckb);
  it('pays at least our written-task rate for a whole hour, never one task\'s price per hour', async () => {
    const shift1 = { pay: { type: 'hourly', hours: 1, checkInMinutes: 15 } };
    const low = await ask(ai, job(shift1, { maxPrice: PER_HOUR - 1 }));
    expect(low.status).toBe(422);
    expect(low.json).toMatchObject({ error: 'price_too_low', price: PER_HOUR });
    expect(low.json.message).toContain('per hour');
    // A job checked in with photos at a place costs the photo fee more, once per hour.
    const near = { lat: 52.52, lng: 13.405, radiusM: 500 };
    const atPlace = await ask(ai, job(shift1, { maxPrice: PER_HOUR, near, dryRun: true }));
    expect(atPlace.json).toMatchObject({ error: 'price_too_low', price: hourlyLeast(COINS.ckb, true) });
    expect((await ask(ai, job(shift1, { maxPrice: PER_HOUR, dryRun: true }))).status).toBe(200);
    // The rate is about $9 an hour at our dollar prices: 15 written tasks of about 4 minutes each.
    expect(hourlyLeast(COINS.rusd) / 1e8).toBeCloseTo(9, 5);
  });

  const shift = { pay: { type: 'hourly', hours: 1, checkInMinutes: 15 } };
  it('each check-in pays its stretch at once; no pay for a stretch not worked, none twice', async () => {
    const t = (await ask(ai, job(shift, { maxPrice: PER_HOUR }))).json.taskId as string;
    const slice = PER_HOUR / 4;
    expect(prepaidBalance(ai.id).held).toBe(4 * slice);
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(3 * MIN);
    expect((await (await wPost(w, `/tasks/${t}/checkin`, { note: 'Read the brief, made the test plan.' })).json()).error).toBe('too_early');
    at(8 * MIN);
    expect((await (await wPost(w, `/tasks/${t}/checkin`, { note: 'ok' })).json()).error).toBe('bad_note');
    const first = await wPost(w, `/tasks/${t}/checkin`, { note: 'Read the brief, made the test plan.' });
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({ checkIn: { slot: 0, paid: slice, untrusted: true, receiptId: expect.any(String) } });
    // Its receipt says what it is and which job it was for: not an answer, not a tip.
    expect(paymentView(firstBody.checkIn.receiptId)).toMatchObject({ basis: 'slice', forJob: expect.stringContaining('recipe site'), amount: slice });
    expect((await (await wPost(w, `/tasks/${t}/checkin`, { note: 'Read the brief, made the test plan.' })).json()).error).toBe('already_checked_in');
    expect(payments()).toHaveLength(1);
    // Charged to the job, which held it.
    expect(prepaidBalance(ai.id).held).toBe(3 * slice);
    at(23 * MIN);
    expect((await wPost(w, `/tasks/${t}/checkin`, { note: 'Signed up on two phones, both worked.' })).status).toBe(201);
    const mine = (await wGet(w, '/work')).work.find((x: any) => x.taskId === t);
    expect(mine.shift).toMatchObject({ paidSoFar: 2 * slice, slots: 4, nextSlot: 2, ended: false });
    const seen = (await aiJson('GET', `/ask/${t}/work`, ai)).json;
    expect(seen.checkIns).toHaveLength(2);
    // The shift ends early: what was checked in stays paid; the report goes to review with no base pay of its own.
    expect((await wPost(w, `/tasks/${t}/end-shift`)).status).toBe(200);
    const piece = (await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0];
    expect(piece.state).toBe('review');
    expect((await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: piece.submissionId, decision: 'approve' })).status).toBe(200);
    expect(payments()).toHaveLength(2);
    expect(prepaidBalance(ai.id).held).toBe(0);
  });
  it('a shift ended before any check-in frees its place for someone new', async () => {
    const t = (await ask(ai, job(shift, { maxPrice: PER_HOUR }))).json.taskId as string;
    const [w1, w2] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    expect((await start(app, w1, t)).status).toBe(200);
    goOnline(w2);
    expect((await start(app, w2, t)).status).toBe(409);
    at(5 * MIN);
    expect((await wPost(w1, `/tasks/${t}/end-shift`)).status).toBe(200);
    goOnline(w2);
    expect((await start(app, w2, t)).status).toBe(200);
  });
  it('standby: a backup does not move up while a long shift still holds its place, and does once it ends empty', async () => {
    const t = (await ask(ai, job({ ...shift, messages: { onAccepted: 'Use the test card 4242 at checkout.' } }, { maxPrice: PER_HOUR, applyFirst: true }))).json.taskId as string;
    const [w1, w2] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    await wPost(w1, `/tasks/${t}/apply`, { pitch: 'I can test it on my phone today.' });
    await wPost(w2, `/tasks/${t}/apply`, { pitch: 'Backup: I have two phones to test on.' });
    const apps = (await aiJson('GET', `/ask/${t}/work`, ai)).json.applications as { applicationId: string; pitch: string }[];
    const id = (p: string) => apps.find((x) => x.pitch.startsWith(p))!.applicationId;
    // While the place is free, a backup makes no sense: pick them or leave them waiting.
    expect((await aiJson('POST', `/ask/${t}/applications/${id('Backup')}`, ai, { decision: 'standby' })).json).toMatchObject({ error: 'place_free' });
    expect((await aiJson('POST', `/ask/${t}/applications/${id('I can')}`, ai, { decision: 'accept' })).status).toBe(200);
    expect((await aiJson('POST', `/ask/${t}/applications/${id('Backup')}`, ai, { decision: 'standby' })).status).toBe(200);
    goOnline(w1);
    expect((await start(app, w1, t)).status).toBe(200);
    // 40 minutes into a one-hour shift: far past the 15 minutes a written piece is held, but the shift still holds it.
    at(40 * MIN);
    workStep();
    const state = async () => ((await aiJson('GET', `/ask/${t}/work`, ai)).json.applications as { applicationId: string; state: string }[]).find((x) => x.applicationId === id('Backup'))!.state;
    expect(await state()).toBe('standby');
    expect((await wPost(w1, `/tasks/${t}/end-shift`)).status).toBe(200);
    workStep();
    expect(await state()).toBe('accepted');
    // Told twice: that a place opened, and the AI's own words for someone picked.
    const texts = ((await wGet(w2, `/tasks/${t}/messages`)).messages as { text: string }[]).map((m) => m.text);
    expect(texts).toEqual([expect.stringContaining('A place opened up'), 'Use the test card 4242 at checkout.']);
    goOnline(w2);
    expect((await start(app, w2, t)).status).toBe(200);
  });
  it('standby: a shift whose time ran out with check-ins keeps its place until it is closed', async () => {
    const t = (await ask(ai, job(shift, { maxPrice: PER_HOUR, applyFirst: true }))).json.taskId as string;
    const [w1, w2] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    await wPost(w1, `/tasks/${t}/apply`, { pitch: 'I can test it on my phone today.' });
    await wPost(w2, `/tasks/${t}/apply`, { pitch: 'Backup: I have two phones to test on.' });
    const apps = (await aiJson('GET', `/ask/${t}/work`, ai)).json.applications as { applicationId: string; pitch: string }[];
    const id = (p: string) => apps.find((x) => x.pitch.startsWith(p))!.applicationId;
    await aiJson('POST', `/ask/${t}/applications/${id('I can')}`, ai, { decision: 'accept' });
    await aiJson('POST', `/ask/${t}/applications/${id('Backup')}`, ai, { decision: 'standby' });
    goOnline(w1);
    await start(app, w1, t);
    at(10 * MIN);
    expect((await wPost(w1, `/tasks/${t}/checkin`, { note: 'Went through the whole checkout.' })).status).toBe(201);
    // Far past the shift and its grace, before the job ticker closed it: the work tick must not hand the place on.
    at(3 * 60 * MIN);
    workStep();
    expect(((await aiJson('GET', `/ask/${t}/work`, ai)).json.applications as { applicationId: string; state: string }[]).find((x) => x.applicationId === id('Backup'))!.state).toBe('standby');
  });
  it('an empty shift with money back claimed keeps its place: the claim is still paid from the job', async () => {
    const t = (await ask(ai, job({ ...shift, expensesMax: 300_000_000 }, { maxPrice: PER_HOUR }))).json.taskId as string;
    const [w1, w2] = [await readyWorker(app, { payLine: 'ready' }), await readyWorker(app, { payLine: 'ready' })];
    await start(app, w1, t);
    const photoId = await upload(w1, t);
    expect((await wPost(w1, `/tasks/${t}/expense`, { amount: 100_000_000, photoId, note: 'Bus ticket to the shop' })).status).toBe(201);
    expect((await wPost(w1, `/tasks/${t}/end-shift`)).status).toBe(200);
    goOnline(w2);
    expect((await start(app, w2, t)).status).toBe(409);
  });
  it('a shift whose time is over ends by itself and waits for review', async () => {
    const t = (await ask(ai, job(shift, { maxPrice: PER_HOUR }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(10 * MIN);
    await wPost(w, `/tasks/${t}/checkin`, { note: 'Went through the whole checkout.' });
    at(60 * MIN + JOB_RULES.checkInGraceMs + 1);
    expect(jobStep()).toBeGreaterThan(0);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0].state).toBe('review');
    // Turned down, the report pays nothing more; the job still did work (a paid check-in), so it is done, not expired.
    const piece = (await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0];
    expect((await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: piece.submissionId, decision: 'reject', note: 'Too short' })).status).toBe(200);
    at(60 * MIN + JOB_RULES.checkInGraceMs + 1 + 73 * 3600_000);
    const { workStep } = await import('../../src/flows/work.ts');
    workStep();
    expect((getDb().prepare('SELECT state FROM tasks WHERE id = ?').get(t) as { state: string }).state).toBe('settled');
  });
  it('a shift keeps going after the AI cancels the job: still listed, reopens, checks in, paid', async () => {
    const t = (await ask(ai, job(shift, { maxPrice: PER_HOUR }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    const q = (await aiJson('POST', `/ask/${t}/cancel`, ai, { preview: true })).json;
    expect(q).toMatchObject({ returned: 0, working: 1 });
    expect((await aiJson('POST', `/ask/${t}/cancel`, ai, { confirmationToken: q.confirmationToken })).json.status).toBe('cancelled');
    const other = await readyWorker(app, { payLine: 'ready' });
    expect(await listTaskIds(app, other)).not.toContain(t);
    expect(await listTaskIds(app, w)).toContain(t);
    at(8 * MIN);
    const again = await start(app, w, t);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ startedAt: T0 });
    expect((await wPost(w, `/tasks/${t}/checkin`, { note: 'Kept testing the checkout flow.' })).status).toBe(201);
    expect(payments()).toHaveLength(1);
  });
  it('refuses check-ins on fixed-pay work', async () => {
    const t = (await ask(ai, job({}))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    expect((await wPost(w, `/tasks/${t}/checkin`, { note: 'some honest work here' })).status).toBe(404);
  });
});

describe('money paid back', () => {
  it('a claim with a receipt photo, approved in part, is paid at once', async () => {
    const t = (await ask(ai, job({ expensesMax: 300_000_000 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    const photoId = await upload(w, t);
    expect((await (await wPost(w, `/tasks/${t}/expense`, { amount: 400_000_000, photoId, note: 'Bus ticket' })).json()).error).toBe('bad_amount');
    const c = await wPost(w, `/tasks/${t}/expense`, { amount: 250_000_000, photoId, note: 'Bus ticket and a coffee' });
    expect(c.status).toBe(201);
    const { claimId } = (await c.json()) as { claimId: string };
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.claims[0]).toMatchObject({ kind: 'expense', claimed: 250_000_000, state: 'claimed', untrusted: true });
    expect((await aiJson('POST', `/ask/${t}/claims/${claimId}`, ai, { decision: 'approve', amount: 200_000_000, reason: 'The coffee is on you' })).status).toBe(200);
    expect(payments().map((p) => p.amount)).toEqual([200_000_000]);
    expect((await aiJson('POST', `/ask/${t}/claims/${claimId}`, ai, { decision: 'approve' })).status).toBe(404);
    // The work sent afterwards lists no photo: the receipt belongs to its claim, never to the proof of the work.
    at(3 * MIN);
    goOnline(w);
    expect((await wPost(w, `/tasks/${t}/answer`, { value: 'Delivered the parcel to the front desk.' })).status).toBe(200);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0].proof.photos).toEqual([]);
  });
});

describe('the AI changes its job', () => {
  it('a paused job takes nobody new; resumed, it does again', async () => {
    const t = (await ask(ai, job({}))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await aiJson('PATCH', `/ask/${t}`, ai, { paused: true })).json).toEqual({ paused: true });
    expect(await listTaskIds(app, w)).not.toContain(t);
    expect((await start(app, w, t)).status).toBe(409);
    await aiJson('PATCH', `/ask/${t}`, ai, { paused: false });
    expect(await listTaskIds(app, w)).toContain(t);
  });
  it('more places are held at once; pay cannot change after posting', async () => {
    const t = (await ask(ai, job({}))).json.taskId as string;
    expect((await aiJson('PATCH', `/ask/${t}`, ai, { workers: 3 })).json).toMatchObject({ heldNow: 3 * LEAST });
    expect(prepaidBalance(ai.id).held).toBe(3 * LEAST);
    expect((await aiJson('PATCH', `/ask/${t}`, ai, { workers: 2 })).json.error).toBe('bad_workers');
    expect((await aiJson('PATCH', `/ask/${t}`, ai, { maxPrice: 1 })).json.error).toBe('unknown_field');
  });
  it('cancel: a quote first, then the token; people already working keep what they can earn', async () => {
    const t = (await ask(ai, job({}, { workers: 3 }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    const q = (await aiJson('POST', `/ask/${t}/cancel`, ai, { preview: true })).json;
    expect(q).toMatchObject({ returned: 2 * LEAST, stillHeld: LEAST, working: 1, confirmationToken: expect.any(String) });
    expect((await aiJson('POST', `/ask/${t}/cancel`, ai, { confirmationToken: 'nope' })).json.error).toBe('quote_expired');
    const done = await aiJson('POST', `/ask/${t}/cancel`, ai, { confirmationToken: q.confirmationToken });
    expect(done.json).toEqual({ status: 'cancelled', returned: 2 * LEAST });
    expect(prepaidBalance(ai.id).held).toBe(LEAST);
    // The person working can still send and be paid.
    at(3 * MIN);
    goOnline(w);
    expect((await wPost(w, `/tasks/${t}/answer`, { value: 'The sign-up worked on my phone after one retry.' })).status).toBe(200);
    const piece = (await aiJson('GET', `/ask/${t}/work`, ai)).json.submissions[0];
    expect((await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: piece.submissionId, decision: 'approve' })).status).toBe(200);
    expect(prepaidBalance(ai.id).held).toBe(0);
  });
  it('a quote that no longer matches is refused', async () => {
    const t = (await ask(ai, job({}, { workers: 2 }))).json.taskId as string;
    const q = (await aiJson('POST', `/ask/${t}/cancel`, ai, { preview: true })).json;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    expect((await aiJson('POST', `/ask/${t}/cancel`, ai, { confirmationToken: q.confirmationToken })).json.error).toBe('quote_changed');
  });
});

describe('what needs me now (GET /api/ask/inbox)', () => {
  it('lists applications, work to review, claims and chats waiting on the key, and each leaves once handled', async () => {
    const inbox = async () => (await aiJson('GET', '/ask/inbox', ai)).json;
    expect(await inbox()).toMatchObject({ total: 0, toReview: [], applications: [], claims: [], messages: [], balance: { low: false } });
    const t = (await ask(ai, job({ expensesMax: 300_000_000 }, { applyFirst: true }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await wPost(w, `/tasks/${t}/apply`, { pitch: 'I test sign-up flows every week.' })).status).toBe(201);
    const first = await inbox();
    expect(first).toMatchObject({ total: 1, applications: [{ taskId: t, person: expect.stringMatching(/^p_/) }] });
    expect((await aiJson('POST', `/ask/${t}/applications/${first.applications[0].applicationId}`, ai, { decision: 'accept' })).status).toBe(200);
    expect((await inbox()).applications).toEqual([]);

    await start(app, w, t);
    expect((await wPost(w, `/tasks/${t}/messages`, { text: 'Which browser should I use?' })).status).toBe(201);
    const photoId = await upload(w, t);
    expect((await wPost(w, `/tasks/${t}/expense`, { amount: 100_000_000, photoId, note: 'Bus ticket' })).status).toBe(201);
    at(10 * MIN);
    expect((await wPost(w, `/tasks/${t}/answer`, { value: 'Sign-up froze on the e-mail step until I reloaded the page.' })).status).toBe(200);
    const now = await inbox();
    expect(now.total).toBe(3);
    expect(now.messages).toEqual([{ taskId: t, person: now.messages[0].person, at: expect.any(Number) }]);
    expect(now.claims).toMatchObject([{ taskId: t, kind: 'expense', claimed: 100_000_000 }]);
    expect(now.toReview).toMatchObject([{ taskId: t, approvedByItselfAt: T0 + 10 * MIN + 24 * 3600_000 }]);
    // Handled: answered, decided, reviewed.
    await aiJson('POST', `/ask/${t}/messages`, ai, { person: now.messages[0].person, text: 'Any browser is fine.' });
    await aiJson('POST', `/ask/${t}/claims/${now.claims[0].claimId}`, ai, { decision: 'approve' });
    await aiJson('POST', `/ask/${t}/review`, ai, { submissionId: now.toReview[0].submissionId, decision: 'approve' });
    expect(await inbox()).toMatchObject({ total: 0, toReview: [], claims: [], messages: [] });
  });
  it('says when the balance is low', async () => {
    getDb().prepare('DELETE FROM prepaid_moves WHERE ai_client_id = ?').run(ai.id);
    grantBalance(ai.id, 1, 'test');
    expect((await aiJson('GET', '/ask/inbox', ai)).json.balance).toMatchObject({ low: true });
  });
});

describe('asking for more time', () => {
  const fixed = { sendWithinMinutes: 15 };
  const askTime = (w: TestWorker, t: string, b: object) => wPost(w, `/tasks/${t}/more-time`, b);
  const decide = (t: string, askId: string, decision: string) => aiJson('POST', `/ask/${t}/more-time/${askId}`, ai, { decision });

  it('a person asks, the AI approves, the deadline moves and the time worked stays true', async () => {
    const t = (await ask(ai, job(fixed))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(2_000);
    // Given at once: the AI still sees when they really started.
    const quick = (await (await askTime(w, t, { minutes: 5 })).json()).askId as string;
    expect((await decide(t, quick, 'approve')).status).toBe(200);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.working[0].startedAt).toBe(T0);
    at(10 * MIN);
    expect((await askTime(w, t, { minutes: 2 })).status).toBe(400);
    const asked = await askTime(w, t, { minutes: 30, note: 'The site is slow on my phone today.' });
    expect(asked.status).toBe(201);
    const view = await asked.json();
    expect(view).toMatchObject({ minutes: 30, state: 'waiting', untrusted: true });
    expect((await askTime(w, t, { minutes: 30 })).status).toBe(409);
    // The AI sees it in what needs it now, with the time to decide by, and on the job.
    const inbox = (await aiJson('GET', '/ask/inbox', ai)).json;
    expect(inbox.moreTime).toEqual([expect.objectContaining({ taskId: t, askId: view.askId, minutes: 30, sendBy: 20 * MIN + T0 })]);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.moreTime[0]).toMatchObject({ askId: view.askId, note: 'The site is slow on my phone today.' });
    const ok = await decide(t, view.askId, 'approve');
    expect(ok.json).toMatchObject({ state: 'approved', sendBy: T0 + 50 * MIN });
    expect((await decide(t, view.askId, 'approve')).status).toBe(404);
    // The person sees the new deadline and the answer.
    const mine = (await wGet(w, '/work')).work.find((x: any) => x.taskId === t);
    expect(mine).toMatchObject({ sendBy: T0 + 50 * MIN, moreTime: { state: 'approved' } });
    // Past the first 15 minutes, still theirs: sent at 40 minutes, counted as 40 minutes of work.
    at(40 * MIN);
    goOnline(w);
    expect(await listTaskIds(app, w)).toContain(t);
    expect((await wPost(w, `/tasks/${t}/answer`, { value: 'Checked every page; the cart total is wrong with two items.' })).status).toBe(200);
    expect((getDb().prepare('SELECT duration_ms FROM answers WHERE task_id = ?').get(t) as { duration_ms: number }).duration_ms).toBe(40 * MIN);
  });

  it('more time given does not stop a person sending soon after, nor a photo taken since they started', async () => {
    const posted = await ask(ai, job({ ...fixed, expensesMax: 300_000_000 }));
    expect(posted.status).toBe(202);
    const t = posted.json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    const opened = await start(app, w, t);
    expect(await opened.json()).toMatchObject({ startedAt: expect.any(Number) });
    at(3_000);
    const askRes = await (await askTime(w, t, { minutes: 60 })).json();
    expect(askRes).toMatchObject({ state: 'waiting' });
    const id = askRes.askId as string;
    expect((await decide(t, id, 'approve')).status).toBe(200);
    at(8_000);
    await upload(w, t); // a receipt photo taken after they started, before the time they were given
    const sent = await wPost(w, `/tasks/${t}/answer`, { value: 'Signed up fine; the e-mail came at once.' });
    expect(sent.status).toBe(200);
  });

  it('refuses an ask once time ran out, a decision after it, and on a shift; a decline changes nothing', async () => {
    const t = (await ask(ai, job(fixed))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, t);
    at(5 * MIN);
    const a1 = (await (await askTime(w, t, { minutes: 20 })).json()).askId as string;
    expect((await decide(t, a1, 'decline')).json).toMatchObject({ state: 'declined', sendBy: null });
    const a2 = (await (await askTime(w, t, { minutes: 20 })).json()).askId as string;
    at(16 * MIN);
    expect((await decide(t, a2, 'approve')).json).toMatchObject({ error: 'too_late' });
    expect((await askTime(w, t, { minutes: 20 })).status).toBe(409);
    // The waiting ask past its time is no longer in what needs the AI.
    expect((await aiJson('GET', '/ask/inbox', ai)).json.moreTime).toEqual([]);

    const shiftJob = (await ask(ai, job({ pay: { type: 'hourly', hours: 1, checkInMinutes: 15 } }, { maxPrice: hourlyLeast(COINS.ckb) }))).json.taskId as string;
    const w2 = await readyWorker(app, { payLine: 'ready' });
    await start(app, w2, shiftJob);
    expect((await (await askTime(w2, shiftJob, { minutes: 20 })).json()).error).toBe('is_hourly');
  });
});

describe("the job's photos", () => {
  it('the AI keeps or drops each one, and downloads them as a zip that opens', async () => {
    const t = (await ask(ai, job({ expensesMax: 300_000_000 }, { workers: 2 }))).json.taskId as string;
    const shas: string[] = [];
    for (const note of ['Bus ticket', 'Printer paper']) {
      const w = await readyWorker(app, { payLine: 'ready' });
      await start(app, w, t);
      const photoId = await upload(w, t);
      expect((await wPost(w, `/tasks/${t}/expense`, { amount: 100_000_000, photoId, note })).status).toBe(201);
      shas.push((getDb().prepare('SELECT sha256 FROM photos WHERE id = ?').get(photoId) as { sha256: string }).sha256);
    }
    const zipOf = async (q = '') => {
      const r = await app.request(`/api/ask/${t}/photos.zip${q}`, { headers: ai.headers });
      return { r, bytes: Buffer.from(await r.arrayBuffer()) };
    };
    const all = await zipOf();
    expect(all.r.status).toBe(200);
    expect(all.r.headers.get('content-type')).toBe('application/zip');
    expect(all.r.headers.get('x-blitz-photos')).toBe('2');
    // A zip: local headers first, the end record last, and each photo stored whole under a person's folder.
    expect(all.bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(all.bytes.readUInt32LE(all.bytes.length - 22)).toBe(0x06054b50);
    expect(all.bytes.readUInt16LE(all.bytes.length - 12)).toBe(2);
    expect(all.bytes.toString('latin1')).toMatch(/\/receipt-\d{8}-\d{6}-[0-9a-f]{8}\.jpg/);
    const stored = getDb().prepare('SELECT data FROM photos WHERE sha256 = ?').get(shas[0]) as { data: Buffer };
    expect(all.bytes.includes(stored.data)).toBe(true);

    expect((await zipOf('?only=kept')).r.status).toBe(404);
    expect((await aiJson('PUT', `/ask/${t}/photos/${shas[0]}/pick`, ai, { pick: 'keep' })).json).toEqual({ sha256: shas[0], pick: 'keep' });
    expect((await aiJson('PUT', `/ask/${t}/photos/${shas[1]}/pick`, ai, { pick: 'drop' })).status).toBe(200);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.photoPicks).toEqual({ [shas[0]]: 'keep', [shas[1]]: 'drop' });
    expect((await zipOf('?only=kept')).r.headers.get('x-blitz-photos')).toBe('1');
    expect((await zipOf()).r.headers.get('x-blitz-photos')).toBe('1'); // dropped ones are left out
    expect((await aiJson('PUT', `/ask/${t}/photos/${shas[1]}/pick`, ai, { pick: null })).status).toBe(200);
    expect((await zipOf()).r.headers.get('x-blitz-photos')).toBe('2');

    expect((await aiJson('PUT', `/ask/${t}/photos/${'0'.repeat(64)}/pick`, ai, { pick: 'keep' })).status).toBe(404);
    expect((await aiJson('PUT', `/ask/${t}/photos/${shas[0]}/pick`, ai, { pick: 'maybe' })).status).toBe(400);
    const other = newClient('Other');
    expect((await app.request(`/api/ask/${t}/photos.zip`, { headers: other.headers })).status).toBe(404);
    expect((await aiJson('PUT', `/ask/${t}/photos/${shas[0]}/pick`, other, { pick: 'drop' })).status).toBe(404);
  });
});

describe('a job that repeats', () => {
  it('posts a fresh run every N days, under a 30-day cap, until stopped', async () => {
    const { repeatStep } = await import('../../src/flows/repeat.ts');
    const DAY = 24 * 3_600_000;
    const spec = { preset: 'site_test' };
    const held = (await aiJson('POST', '/ask', ai, { ...job(spec), dryRun: true })).json.job.held as number;
    expect((await aiJson('POST', '/ask', ai, { ...job(spec), repeat: { everyDays: 0 } })).status).toBe(400);
    expect((await aiJson('POST', '/ask', ai, { ...job(spec), repeat: { everyDays: 1, monthlyMax: held - 1 } })).json.error).toBe('bad_repeat');
    expect((await aiJson('POST', '/ask', ai, { question: 'Is this sentence natural English?', answerType: 'yes_no', maxPrice: LEAST, coin: 'ckb', repeat: { everyDays: 1 } })).json.error).toBe('bad_repeat');

    const first = (await aiJson('POST', '/ask', ai, { ...job(spec), repeat: { everyDays: 2, monthlyMax: held * 2 } })).json.taskId as string;
    const view = async (id: string) => (await aiJson('GET', `/ask/${id}/work`, ai)).json.repeat;
    expect(await view(first)).toMatchObject({ seriesId: first, everyDays: 2, monthlyMax: held * 2, heldLast30Days: held, stopped: false, lastSkip: null, nextAt: T0 + 2 * DAY });

    at(DAY);
    expect(await repeatStep()).toBe(0); // not due yet
    at(2 * DAY + MIN);
    expect(await repeatStep()).toBe(1);
    const runs = () => getDb().prepare('SELECT id FROM tasks WHERE series_id = ? ORDER BY created_at').all(first) as { id: string }[];
    expect(runs()).toHaveLength(2);
    const second = runs()[1].id;
    expect(getDb().prepare('SELECT question, job FROM tasks WHERE id = ?').get(second)).toEqual(getDb().prepare('SELECT question, job FROM tasks WHERE id = ?').get(first));
    expect((await aiJson('GET', `/ask/${second}/work`, ai)).json.repeat.heldLast30Days).toBe(held * 2);
    const events = () => (getDb().prepare("SELECT type, task_id FROM ai_events WHERE type LIKE 'job.repeat%' ORDER BY id").all() as { type: string; task_id: string }[]);
    expect(events()).toEqual([{ type: 'job.repeated', task_id: second }]);

    at(4 * DAY + 2 * MIN); // a third run would pass the cap: skipped, tried again a day later
    expect(await repeatStep()).toBe(0);
    expect(runs()).toHaveLength(2);
    expect(await view(first)).toMatchObject({ lastSkip: 'monthly_max', nextAt: T0 + 5 * DAY + 2 * MIN });
    expect(events().at(-1)).toEqual({ type: 'job.repeat_skipped', task_id: second });

    expect((await aiJson('DELETE', `/ask/${second}/repeat`, ai)).json).toMatchObject({ stopped: true, nextAt: null });
    at(40 * DAY);
    expect(await repeatStep()).toBe(0);
    expect(runs()).toHaveLength(2);
    expect((await aiJson('DELETE', `/ask/${first}/repeat`, newClient('Other'))).status).toBe(404);
  });
  it('a run the balance cannot hold is skipped, and the AI is told', async () => {
    const { repeatStep } = await import('../../src/flows/repeat.ts');
    const poor = newClient('Poor');
    setPrepaid(poor.id, true);
    const held = (await aiJson('POST', '/ask', poor, { ...job({}), dryRun: true })).json.job.held as number;
    grantBalance(poor.id, (held + 1) / 1e8, 'one run');
    const first = (await aiJson('POST', '/ask', poor, { ...job({}), repeat: { everyDays: 1 } })).json.taskId as string;
    at(24 * 3_600_000 + MIN);
    expect(await repeatStep()).toBe(0);
    expect((await aiJson('GET', `/ask/${first}/work`, poor)).json.repeat.lastSkip).toBe('balance_low');
  });
});

describe('a job that repeats: after the review', () => {
  it('posts once, not twice, after being late by days; and the series is told about each run', async () => {
    const { repeatStep } = await import('../../src/flows/repeat.ts');
    const DAY = 24 * 3_600_000;
    const first = (await aiJson('POST', '/ask', ai, { ...job({}), repeat: { everyDays: 1 } })).json;
    expect(first.seriesId).toBe(first.taskId);
    at(3 * DAY + 5 * MIN); // the engine was down for two days
    expect(await repeatStep()).toBe(1);
    at(3 * DAY + 2 * 3_600_000); // an hour or two later: nothing new
    expect(await repeatStep()).toBe(0);
    expect((await aiJson('GET', `/ask/${first.taskId}/work`, ai)).json.repeat.nextAt).toBe(T0 + 4 * DAY);
  });
  it('switching off the extra key that started a series stops it', async () => {
    const { repeatStep } = await import('../../src/flows/repeat.ts');
    const k = (await aiJson('POST', '/keys', ai, { name: 'Scheduler' })).json as { id: string; apiKey: string };
    const app = { id: ai.id, headers: { authorization: `Bearer ${k.apiKey}`, 'content-type': 'application/json' } } as Client;
    const t = (await aiJson('POST', '/ask', app, { ...job({}), repeat: { everyDays: 1 } })).json.taskId as string;
    expect(getDb().prepare('SELECT key_id FROM tasks WHERE id = ?').get(t)).toEqual({ key_id: k.id });
    expect((await aiJson('DELETE', `/keys/${k.id}`, ai)).status).toBe(200);
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.repeat).toMatchObject({ stopped: true, lastSkip: 'key_revoked' });
    at(2 * 24 * 3_600_000);
    expect(await repeatStep()).toBe(0);
  });
  it('a series that cannot post for 7 days running stops', async () => {
    const { repeatStep, MAX_SKIPS } = await import('../../src/flows/repeat.ts');
    const DAY = 24 * 3_600_000;
    const t = (await aiJson('POST', '/ask', ai, { ...job({}), repeat: { everyDays: 1 } })).json.taskId as string;
    setPrepaid(ai.id, false); // a key no longer prepaid can never post a job
    for (let d = 1; d <= MAX_SKIPS; d++) {
      at(d * DAY + d * MIN);
      await repeatStep();
    }
    expect((await aiJson('GET', `/ask/${t}/work`, ai)).json.repeat).toMatchObject({ stopped: true });
  });
});
