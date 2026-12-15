// Panel vote (the "Panel vote" ready product): a choice question whose options each carry a link people open to
// judge them, and an optional short reason from each person. Links are checked so they can only open a public
// web page; reasons reach the AI only with the paid answers, in the same order as the receipts.
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { PANEL_RULES } from '../../src/contract.ts';
import { grantBalance, prepaidBalance, setPrepaid } from '../../src/flows/prepaid.ts';
import { panelDone } from '../../src/checks/panel.ts';
import { crowdRows } from '../../src/accounts/skills.ts';
import { answerRaw, auth, readyWorker, start, type TestWorker } from '../accounts/helpers.ts';
import { app, ask, call, CHOICE, newClient, status, type Client } from './helpers.ts';

const LINKS = ['https://example.com/logo-a.png', 'https://designs.example.org/b?v=2', null];
const vote = (extra: object = {}) => ({
  question: 'Which logo would you trust most on a banking app?',
  answerType: 'choice',
  options: ['Logo A', 'Logo B', 'Logo C'],
  maxPrice: CHOICE,
  optionLinks: LINKS,
  askReason: true,
  ...extra,
});
/** A panel of `n`, every vote paid. */
const panel = (n: number, extra: object = {}) => vote({ panel: true, workers: n, ...extra });

async function castVote(taskId: string, value: number, reason?: string): Promise<{ w: TestWorker; status: number; json: any }> {
  const w = await readyWorker(app, { payLine: 'ready' });
  const s = await start(app, w, taskId);
  if (s.status !== 200) return { w, status: s.status, json: await s.json() };
  const r = await answerRaw(app, w, taskId, reason === undefined ? { value } : { value, reason });
  return { w, status: r.status, json: await r.json() };
}
const paidVotes = (taskId: string) =>
  (getDb().prepare("SELECT COUNT(*) AS n FROM payments WHERE task_id = ? AND payer = 'server'").get(taskId) as { n: number }).n;

let ai: Client;
beforeEach(() => {
  resetDbForTests();
  ai = newClient();
  setPrepaid(ai.id, true);
  grantBalance(ai.id, 1000, 'test');
});

describe('panel vote', () => {
  it('shows people a link per option and asks for a reason', async () => {
    const r = await ask(ai, vote());
    expect(r.status).toBe(202);
    const w = await readyWorker(app, { payLine: 'ready' });
    const list = (await (await app.request('/api/worker/tasks', { headers: auth(w.token) })).json()) as { tasks: any[] };
    const t = list.tasks.find((x) => x.id === r.json.taskId);
    expect(t).toMatchObject({ optionLinks: ['https://example.com/logo-a.png', 'https://designs.example.org/b?v=2', null], askReason: true });
  });

  it('gives the AI each reason with the paid answer, never before', async () => {
    const r = await ask(ai, vote());
    const taskId = r.json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await start(app, w, taskId)).status).toBe(200);
    // Too long, or not text: refused in plain words.
    const long = await answerRaw(app, w, taskId, { value: 1, reason: 'x'.repeat(PANEL_RULES.reasonMaxChars + 1) });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: 'bad_reason' });
    const ok = await answerRaw(app, w, taskId, { value: 1, reason: '  The shield shape reads as safe.  ' });
    expect(ok.status).toBe(200);
    const s = await status(ai, taskId);
    expect(s.json).toMatchObject({ status: 'settled', answers: [1], reasons: ['The shield shape reads as safe.'] });
    expect(s.json.reasons).toHaveLength((s.json.receipts as string[]).length);
    const mine = (await (await call('GET', '/ask', ai.headers)).json()) as { questions: any[] };
    expect(mine.questions.find((q) => q.taskId === taskId)).toMatchObject({ reasons: ['The shield shape reads as safe.'], optionLinks: LINKS });
  });

  it('a reason is optional, and refused on a question that did not ask for one', async () => {
    const a = (await ask(ai, vote())).json.taskId as string;
    const b = (await ask(ai, vote({ askReason: false, optionLinks: undefined, question: 'Which name sounds friendliest?' }))).json.taskId as string;
    const w = await readyWorker(app, { payLine: 'ready' });
    await start(app, w, a);
    expect((await answerRaw(app, w, a, { value: 0 })).status).toBe(200);
    expect((await status(ai, a)).json).toMatchObject({ status: 'settled', reasons: [null] });
    const w2 = await readyWorker(app, { payLine: 'ready' });
    await start(app, w2, b);
    const r = await answerRaw(app, w2, b, { value: 0, reason: 'nice' });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: 'no_reason_asked' });
    expect((await answerRaw(app, w2, b, { value: 0 })).status).toBe(200);
    expect((await status(ai, b)).json.reasons).toBeUndefined();
  });

  it('only a link to a public web page is accepted', async () => {
    for (const bad of [
      'http://example.com/a',
      'https://192.168.1.1/admin',
      'https://[::1]/x',
      'https://localhost/x',
      'https://router.local/x',
      'https://user:pw@example.com/x',
      'javascript:alert(1)',
      'https://intranet/x',
      `https://example.com/${'a'.repeat(PANEL_RULES.linkMaxChars)}`,
      42,
    ]) {
      const r = await ask(ai, vote({ optionLinks: [bad, null, null] }));
      expect(r.status, String(bad)).toBe(400);
      expect(r.json).toMatchObject({ error: 'bad_option_links', retry: 'after_fix' });
    }
    // One entry per option; only for a choice question.
    expect((await ask(ai, vote({ optionLinks: [null, null] }))).json).toMatchObject({ error: 'bad_option_links' });
    const yesNo = { question: 'Is this logo readable?', answerType: 'yes_no', maxPrice: CHOICE };
    expect((await ask(ai, { ...yesNo, optionLinks: [] })).json).toMatchObject({ error: 'bad_option_links' });
    expect((await ask(ai, { ...yesNo, askReason: true })).json).toMatchObject({ error: 'bad_ask_reason' });
    // All empty: a plain choice question, no links stored.
    const plain = (await ask(ai, vote({ optionLinks: [null, '', null], askReason: false }))).json.taskId as string;
    expect(getDb().prepare('SELECT option_links, ask_reason FROM tasks WHERE id = ?').get(plain)).toEqual({ option_links: null, ask_reason: 0 });
  });

  it('pays every vote, the minority too: there is no right answer', async () => {
    const r = await ask(ai, panel(3));
    expect(r.status).toBe(202);
    const taskId = r.json.taskId as string;
    for (const [v, why] of [[0, 'Clean lines.'], [1, undefined], [0, 'Feels calm.']] as const) {
      const c = await castVote(taskId, v, why);
      expect(c.status).toBe(200);
      expect(c.json.check).toBe('passed');
    }
    expect(paidVotes(taskId)).toBe(3);
    const s = await status(ai, taskId);
    expect(s.json).toMatchObject({ status: 'settled', answers: [0, 1, 0], reasons: ['Clean lines.', null, 'Feels calm.'] });
    expect(getDb().prepare('SELECT state, result FROM tasks WHERE id = ?').get(taskId)).toEqual({ state: 'settled', result: '0' });
    // A fourth person cannot join a full panel.
    const late = await castVote(taskId, 2);
    expect(late.status).toBe(409);
    // Everything not voted comes back: nothing is held any more.
    expect(prepaidBalance(ai.id).held).toBe(0);
  });

  it('holds every place, and stops early only when asked and the winner cannot change', async () => {
    const preview = await ask(ai, panel(5, { dryRun: true }));
    expect(preview.json).toMatchObject({ maxCost: 5 * CHOICE });
    // A panel of 2 holds 2 votes, not a majority question's 3.
    expect((await ask(ai, panel(2, { dryRun: true }))).json).toMatchObject({ maxCost: 2 * CHOICE });
    const two = (await ask(ai, panel(2))).json.taskId as string;
    expect(prepaidBalance(ai.id).held).toBe(2 * CHOICE);
    getDb().prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ?").run(two);
    const taskId = (await ask(ai, panel(5, { stopWhenClear: true }))).json.taskId as string;
    expect(prepaidBalance(ai.id).held).toBe(5 * CHOICE);
    await castVote(taskId, 1);
    await castVote(taskId, 1);
    expect((await status(ai, taskId)).json.status).toBe('waiting');
    await castVote(taskId, 1); // 3 of 5 for B: the last 2 cannot change it
    expect((await status(ai, taskId)).json).toMatchObject({ status: 'settled', answers: [1, 1, 1] });
    expect(paidVotes(taskId)).toBe(3);
    expect(prepaidBalance(ai.id).held).toBe(0);
    // Without stopWhenClear, all 5 vote.
    const all = (await ask(ai, panel(5))).json.taskId as string;
    for (let i = 0; i < 3; i++) await castVote(all, 1);
    expect((await status(ai, all)).json.status).toBe('waiting');
  });

  it("never moves anyone's skill", async () => {
    const taskId = (await ask(ai, panel(3))).json.taskId as string;
    await castVote(taskId, 0);
    await castVote(taskId, 0);
    await castVote(taskId, 2);
    expect(crowdRows().filter((r) => r.kind === 'choice').reduce((n, r) => n + r.checked, 0)).toBe(0);
  });

  it('is for a prepaid key, a choice question, and has its own limits', async () => {
    const own = newClient('Own node AI');
    expect((await ask(own, panel(3))).json).toMatchObject({ error: 'not_prepaid' });
    for (const [extra, code] of [
      [{ workers: 1 }, 'bad_workers'],
      [{ workers: PANEL_RULES.people.max + 1 }, 'bad_workers'],
      [{ guess: 0 }, 'bad_panel'],
      [{ panel: 'yes' }, 'bad_panel'],
    ] as [object, string][]) {
      expect((await ask(ai, panel(3, extra))).json, JSON.stringify(extra)).toMatchObject({ error: code });
    }
    expect((await ask(ai, vote({ stopWhenClear: true }))).json).toMatchObject({ error: 'bad_panel' });
    expect((await ask(ai, vote({ panel: true, needConfidence: 0.9 }))).json).toMatchObject({ error: 'bad_panel' });
    expect((await ask(ai, { question: 'Is the sky blue today?', answerType: 'yes_no', maxPrice: CHOICE, panel: true })).json).toMatchObject({ error: 'bad_panel' });
    // Its own wait, like "buy until sure".
    expect((await ask(ai, panel(3, { deadlineSeconds: 600 }))).status).toBe(202);
    expect((await ask(ai, vote({ deadlineSeconds: 600 }))).json).toMatchObject({ error: 'bad_deadline' });
    // Default panel size.
    const d = (await ask(ai, vote({ panel: true }))).json;
    expect(d.workers).toBe(PANEL_RULES.people.default);
  });
});

describe('panelDone', () => {
  it('ends when every place voted, or early only when nothing can change the winner', () => {
    expect(panelDone([], 3, true)).toBeNull();
    expect(panelDone([0, 1, 0], 3, false)).toBe(0);
    expect(panelDone([1, 0], 2, false)).toBe(0); // a full tie: the lower option, every vote still paid
    expect(panelDone([2, 2], 5, true)).toBeNull(); // 2 vs 0 with 3 to come
    expect(panelDone([2, 2, 2], 5, true)).toBe(2); // 3 vs 0 with 2 to come
    expect(panelDone([2, 2, 2, 1], 7, true)).toBeNull(); // 3 vs 1 with 3 to come: a tie is still possible
    expect(panelDone([2, 2, 2, 1], 6, true)).toBeNull(); // 3 vs 1 with 2 to come: still a possible tie
    expect(panelDone([2, 2, 2, 1], 5, true)).toBe(2); // 3 vs 1 with 1 to come
    expect(panelDone([2, 2, 2], 5, false)).toBeNull();
  });
});
