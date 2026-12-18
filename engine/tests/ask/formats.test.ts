// Opinion formats, pictures, country, recordings, public profiles, results links and open jobs.
import { beforeEach, describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { COINS, formatProblem, multiChosen, multiCode, rankCode, rankOrder, tapCode, tapPoint } from '../../src/contract.ts';
import { setPrepaid, grantBalance } from '../../src/flows/prepaid.ts';
import { setTextTasksForTests } from '../../src/flows/work.ts';
import { readyWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient } from './helpers.ts';

beforeEach(() => resetDbForTests());
type W = Awaited<ReturnType<typeof readyWorker>>;
const bearer = (w: W, type = 'application/json') => ({ authorization: `Bearer ${w.token}`, 'content-type': type });
const worker = () => readyWorker(app, { payLine: 'ready' });
const NUMBER = COINS.ckb.prices.number;

const picture = (side = 320) => {
  const data = Buffer.alloc(side * side * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 200, 255], i);
  return new Uint8Array(jpeg.encode({ data, width: side, height: side }, 80).data);
};
function rich(name = 'Asker') {
  const ai = newClient(name);
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 500, null);
  return ai;
}
const upload = async (ai: ReturnType<typeof rich>) => {
  const r = await app.request('/api/images', { method: 'POST', headers: { ...ai.headers, 'content-type': 'image/jpeg' }, body: picture() });
  expect(r.status).toBe(201);
  return ((await r.json()) as { imageId: string }).imageId;
};
const answer = async (w: W, taskId: string, value: unknown) => {
  await app.request(`/api/worker/tasks/${taskId}/start`, { method: 'POST', headers: bearer(w) });
  return app.request(`/api/worker/tasks/${taskId}/answer`, { method: 'POST', headers: bearer(w), body: JSON.stringify({ value }) });
};
const taskFor = async (w: W, id: string) =>
  ((await (await app.request('/api/worker/tasks', { headers: bearer(w) })).json()) as { tasks: Record<string, unknown>[] }).tasks.find((t) => t.id === id);

describe('the codes', () => {
  it('round trip every order and choice', () => {
    for (let code = 0; code < 24; code++) expect(rankCode(rankOrder(code, 4))).toBe(code);
    expect(new Set(Array.from({ length: 24 }, (_, c) => rankOrder(c, 4).join())).size).toBe(24);
    expect(multiChosen(multiCode([0, 2]), 4)).toEqual([0, 2]);
    const p = tapPoint(tapCode(0.25, 1));
    expect(p.x).toBeCloseTo(0.25, 2);
    expect(p.y).toBe(1);
  });
  it('refuse impossible answers', () => {
    expect(formatProblem('rating', 0, 0)).not.toBeNull();
    expect(formatProblem('rating', 5, 0)).toBeNull();
    expect(formatProblem('multi', 0, 3)).not.toBeNull();
    expect(formatProblem('multi', 8, 3)).not.toBeNull();
    expect(formatProblem('rank', 6, 3)).not.toBeNull();
    expect(formatProblem('rank', 5, 3)).toBeNull();
    expect(formatProblem('tap', 1_000_000, 0)).not.toBeNull();
    expect(formatProblem('tap', 1.5, 0)).not.toBeNull();
  });
});

describe('asking with a format', () => {
  it('rating: the person sees it, a bad star count is refused, a good one is paid and returned', async () => {
    const ai = rich();
    const w = await worker();
    const { status: s, json } = await ask(ai, { question: 'How good is this name?', answerType: 'number', format: 'rating', panel: true, workers: 2, maxPrice: NUMBER });
    expect(s).toBe(202);
    expect(await taskFor(w, json.taskId as string)).toMatchObject({ format: 'rating', panel: false });
    expect((await answer(w, json.taskId as string, 9)).status).toBe(400);
    expect((await answer(w, json.taskId as string, 4)).status).toBe(200);
    expect(getDb().prepare("SELECT check_state FROM answers WHERE task_id = ?").get(json.taskId)).toEqual({ check_state: 'passed' });
  });
  it('rank carries its options; a format without panel, or with options it does not take, is refused', async () => {
    const ai = rich();
    const w = await worker();
    const ok = await ask(ai, { question: 'Put these in order', answerType: 'number', format: 'rank', panel: true, workers: 2, options: ['A', 'B', 'C'], maxPrice: NUMBER });
    expect(ok.status).toBe(202);
    expect(await taskFor(w, ok.json.taskId as string)).toMatchObject({ format: 'rank', options: ['A', 'B', 'C'] });
    expect((await ask(ai, { question: 'Rate this please', answerType: 'number', format: 'rating', maxPrice: NUMBER })).json.error).toBe('bad_format');
    expect((await ask(ai, { question: 'Rate this please', answerType: 'number', format: 'rating', panel: true, options: ['A', 'B'], maxPrice: NUMBER })).json.error).toBe('bad_options');
  });
  it('pictures: only your own, and a tap needs one', async () => {
    const ai = rich();
    const other = rich('Other');
    const mine = await upload(ai);
    const theirs = await upload(other);
    const body = { question: 'Where would you tap to buy?', answerType: 'number', format: 'tap', panel: true, workers: 2, maxPrice: NUMBER };
    expect((await ask(ai, body)).json.error).toBe('bad_image');
    expect((await ask(ai, { ...body, image: theirs })).json.error).toBe('bad_image');
    expect((await ask(ai, { ...body, image: mine })).status).toBe(202);
    const got = await app.request(`/api/images/${mine}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    expect((await app.request('/api/images/im_aaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });
  it('a picture that is not a JPEG is refused', async () => {
    const ai = rich();
    const r = await app.request('/api/images', { method: 'POST', headers: { ...ai.headers, 'content-type': 'image/jpeg' }, body: new Uint8Array([1, 2, 3]) });
    expect(r.status).toBe(400);
  });
});

describe('a vote of one', () => {
  it('is allowed for your own team, never for strangers', async () => {
    const ai = rich();
    const one = { question: 'How good is this name?', answerType: 'number', format: 'rating', panel: true, workers: 1, maxPrice: NUMBER };
    expect((await ask(ai, one)).status).toBe(400);
    expect((await ask(ai, { ...one, pool: 'mine', dryRun: true })).status).toBe(200);
  });
});

describe('country', () => {
  it('only people in it see or can start the question', async () => {
    const ai = rich();
    const [br, none] = [await worker(), await worker()];
    getDb().prepare("UPDATE workers SET country = 'BR' WHERE id = ?").run(br.id);
    const { json } = await ask(ai, { question: 'Is this Portuguese natural?', answerType: 'yes_no', country: 'BR', maxPrice: COINS.ckb.prices.yes_no });
    expect(await taskFor(br, json.taskId as string)).toBeDefined();
    expect(await taskFor(none, json.taskId as string)).toBeUndefined();
    expect((await app.request(`/api/worker/tasks/${json.taskId}/start`, { method: 'POST', headers: bearer(none) })).status).toBe(409);
    expect((await ask(ai, { question: 'Is this natural?', answerType: 'yes_no', country: 'XX9', maxPrice: COINS.ckb.prices.yes_no })).json.error).toBe('bad_country');
  });
});

describe('results links', () => {
  it('show the answers without names, and stop when switched off', async () => {
    const ai = rich();
    const w = await worker();
    const { json } = await ask(ai, { question: 'Which name?', answerType: 'choice', options: ['Ada', 'Bo'], panel: true, workers: 2, askReason: true, maxPrice: COINS.ckb.prices.choice });
    await app.request(`/api/worker/tasks/${json.taskId}/start`, { method: 'POST', headers: bearer(w) });
    await app.request(`/api/worker/tasks/${json.taskId}/answer`, { method: 'POST', headers: bearer(w), body: JSON.stringify({ value: 0, reason: 'Short and clear.' }) });
    const share = (await (await call('POST', `/ask/${json.taskId}/share`, ai.headers, {})).json()) as { token: string };
    const res = await app.request(`/api/report/${share.token}`);
    expect(res.status).toBe(200);
    const report = (await res.json()) as Record<string, unknown>;
    expect(report).toMatchObject({ question: 'Which name?', answers: [0], reasons: ['Short and clear.'] });
    expect(JSON.stringify(report)).not.toMatch(/w_|p_[A-Za-z0-9]{6}/);
    expect((await call('POST', `/ask/${json.taskId}/share`, rich('x').headers, {})).status).toBe(404);
    expect((await call('DELETE', `/ask/${json.taskId}/share`, ai.headers)).status).toBe(200);
    expect((await app.request(`/api/report/${share.token}`)).status).toBe(404);
  });
});

describe('public profiles', () => {
  it('appear only when switched on, with no contact details, and can be taken down', async () => {
    const w = await worker();
    const put = (body: object) => app.request('/api/worker/profile', { method: 'PUT', headers: bearer(w), body: JSON.stringify(body) });
    const list = async () => ((await (await app.request('/api/profiles')).json()) as { profiles: { name: string; id: string }[] }).profiles;
    expect((await put({ name: 'Meera', bio: 'Tamil and English.' })).status).toBe(200);
    expect(await list()).toHaveLength(0);
    expect((await put({ name: 'Meera', bio: 'write me at meera@example.com', public: true })).status).toBe(400);
    expect((await put({ public: true })).status).toBe(400);
    expect((await put({ name: 'Meera', bio: 'buy at meera-shop.in today', public: true })).status).toBe(400);
    expect((await put({ name: 'Meera', public: true })).status).toBe(200);
    // Listed once one paid answer exists, to a question anyone could take.
    expect(await list()).toHaveLength(0);
    const ai = rich();
    const { json } = await ask(ai, { question: 'How good is this name?', answerType: 'number', format: 'rating', panel: true, workers: 2, maxPrice: NUMBER });
    await answer(w, json.taskId as string, 4);
    getDb().prepare("UPDATE payments SET state = 'paid', paid_at = ? WHERE task_id = ?").run(Date.now(), json.taskId);
    expect((await list())[0]!.name).toBe('Meera');
    const board = (await (await app.request('/api/leaderboard')).json()) as { all: { name: string; answers: number }[] };
    expect(board.all).toEqual([expect.objectContaining({ name: 'Meera', answers: 1 })]);
    const av = await app.request('/api/worker/avatar', { method: 'POST', headers: bearer(w, 'image/jpeg'), body: picture(200) });
    expect(av.status).toBe(201);
    expect((await app.request(`/api/profiles/${(await list())[0]!.id}/avatar`)).status).toBe(200);
    expect((await app.request('/api/leaderboard')).status).toBe(200);
  });
});

describe('recordings and open jobs', () => {
  it('a voice recording is needed, sent, and only the asker can fetch it', async () => {
    setTextTasksForTests(true);
    const ai = rich();
    const w = await worker();
    const { json, status: s } = await ask(ai, { question: 'Read this line aloud for us.', answerType: 'text', maxPrice: COINS.ckb.prices.text, public: true, job: { proof: { recording: 'audio' } } });
    expect(s).toBe(202);
    const jobs = (await (await app.request('/api/open-jobs')).json()) as { jobs: { taskId: string }[] };
    expect(jobs.jobs.map((j) => j.taskId)).toContain(json.taskId);
    await app.request(`/api/worker/tasks/${json.taskId}/start`, { method: 'POST', headers: bearer(w) });
    const bad = await app.request(`/api/worker/tasks/${json.taskId}/media`, { method: 'POST', headers: bearer(w, 'audio/webm'), body: new Uint8Array(64) });
    expect(bad.status).toBe(400);
    const webm = new Uint8Array(64);
    webm.set([0x1a, 0x45, 0xdf, 0xa3]);
    const up = await app.request(`/api/worker/tasks/${json.taskId}/media`, { method: 'POST', headers: bearer(w, 'audio/webm'), body: webm });
    expect(up.status).toBe(201);
    const { mediaId } = (await up.json()) as { mediaId: string };
    getDb().prepare('UPDATE answers SET started_at = started_at - 60000 WHERE task_id = ?').run(json.taskId);
    const sent = await app.request(`/api/worker/tasks/${json.taskId}/answer`, { method: 'POST', headers: bearer(w), body: JSON.stringify({ value: '', proof: { recordingId: mediaId } }) });
    expect(sent.status).toBe(200);
    const got = await call('GET', `/ask/${json.taskId}/media/${mediaId}`, ai.headers);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('audio/webm');
    expect((await call('GET', `/ask/${json.taskId}/media/${mediaId}`, rich('x').headers)).status).toBe(404);
    const work = (await (await call('GET', `/ask/${json.taskId}/work`, ai.headers)).json()) as { submissions: { proof: { recording: string } }[] };
    expect(work.submissions[0]!.proof.recording).toBe(mediaId);
    setTextTasksForTests(null);
  });
});


describe('what a stranger cannot do', () => {
  it('a question for chosen people stays off the public pages', async () => {
    const w = await worker();
    const key = (await (await app.request('/api/ai-keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 't' }) })).json()) as { apiKey: string };
    const headers = { authorization: `Bearer ${key.apiKey}`, 'content-type': 'application/json' };
    const { handle } = getDb().prepare('SELECT handle FROM workers WHERE id = ?').get(w.id) as { handle: string | null };
    const only = handle ?? (await import('../../src/accounts/people.ts')).handleOf(w.id);
    const res = await app.request('/api/ask', { method: 'POST', headers, body: JSON.stringify({ question: 'Only for you: yes or no?', answerType: 'yes_no', maxPrice: COINS.ckb.prices.yes_no, only: [only] }) });
    expect(res.status).toBe(202);
    const { taskId } = (await res.json()) as { taskId: string };
    expect(getDb().prepare('SELECT private FROM tasks WHERE id = ?').get(taskId)).toEqual({ private: 1 });
  });
  it('a free key keeps only a few pictures', async () => {
    const free = newClient('free');
    getDb().prepare('UPDATE ai_clients SET is_demo = 1 WHERE id = ?').run(free.id);
    const post = () => app.request('/api/images', { method: 'POST', headers: { ...free.headers, 'content-type': 'image/jpeg' }, body: picture(64) });
    for (let i = 0; i < 30; i++) expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(429);
  });
});
