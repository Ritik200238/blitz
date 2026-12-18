// Alerts (flows/alerts.ts): who is told, what the message holds, and that our server only calls browser makers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { config } from '../../src/config.ts';
import { alertStep, isPushEndpoint, setSenderForTests, telegramStep, type Sender } from '../../src/flows/alerts.ts';
import { readyWorker } from '../accounts/helpers.ts';
import { app, ask, call, newClient, YES } from './helpers.ts';

type W = Awaited<ReturnType<typeof readyWorker>>;
const bearer = (w: W) => ({ authorization: `Bearer ${w.token}`, 'content-type': 'application/json' });
const sub = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: { p256dh: 'BL7ELU24fJTAlH5Kyl8N6BDCac8u8li', auth: 'juarI8x__VnHvsOg' } });
const question = { question: 'Is this secret greeting natural?', answerType: 'yes_no', maxPrice: YES };

let pushes: { endpoint: string; payload: string }[] = [];
let tg: { method: string; body: Record<string, unknown> }[] = [];
let updates: unknown[] = [];
let gone = false;
const fake: Sender = {
  async push(s, payload) {
    pushes.push({ endpoint: s.endpoint, payload });
    return gone ? 'gone' : 'sent';
  },
  async telegram(method, body) {
    tg.push({ method, body });
    return method === 'getUpdates' ? updates : {};
  },
};

beforeEach(() => {
  resetDbForTests();
  pushes = [];
  tg = [];
  updates = [];
  gone = false;
  setSenderForTests(fake);
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  setSenderForTests(null);
  vi.useRealTimers();
  config.TELEGRAM_BOT_TOKEN = '';
  config.TELEGRAM_BOT_NAME = '';
});

/** A worker with a ready pay line who chose browser alerts and then left the page. */
async function away(n: number): Promise<W> {
  const w = await readyWorker(app, { payLine: 'ready' });
  const r = await app.request('/api/worker/alerts/push', { method: 'POST', headers: bearer(w), body: JSON.stringify(sub(n)) });
  expect(r.status).toBe(201);
  return w;
}
const leave = () => vi.advanceTimersByTime(60_000);

describe('where our server may send', () => {
  it('only to the browser makers, over https', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) {
      expect(isPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://localhost:8427/', 'https://fcm.googleapis.com.evil.example/x', 'https://evilpush.apple.com.example/x', 'https://fcm.googleapis.com:8427/x', 'https://user@fcm.googleapis.com/x', 7]) {
      expect(isPushEndpoint(bad), String(bad)).toBe(false);
    }
  });
  it('refuses any other address from a page', async () => {
    const w = await readyWorker(app);
    const r = await app.request('/api/worker/alerts/push', { method: 'POST', headers: bearer(w), body: JSON.stringify({ ...sub(1), endpoint: 'https://127.0.0.1/x' }) });
    expect(r.status).toBe(422);
  });
});

describe('who is told', () => {
  it('someone away, once, with the pay and never the question', async () => {
    await away(1);
    leave();
    await ask(newClient(), question);
    await alertStep();
    await alertStep();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.payload).not.toContain('secret');
    expect(JSON.parse(pushes[0]!.payload)).toMatchObject({ url: `${config.SITE_URL}/tasks` });
  });
  it('not someone whose page is open', async () => {
    await away(1); // registered and online just now
    await ask(newClient(), question);
    await alertStep();
    expect(pushes).toHaveLength(0);
  });
  it('not more often than the rule allows', async () => {
    await away(1);
    leave();
    const ai = newClient();
    await ask(ai, question);
    await alertStep();
    await ask(ai, { ...question, question: 'Another one?' });
    await alertStep();
    expect(pushes).toHaveLength(1);
    vi.advanceTimersByTime(11 * 60_000);
    await ask(ai, { ...question, question: 'A third one?' });
    await alertStep();
    expect(pushes).toHaveLength(2);
  });
  it('only the asker’s own people for a private group, and the crowd later for mine_then_crowd', async () => {
    const ai = newClient();
    const mine = await away(1);
    await away(2);
    const code = ((await (await call('POST', '/my-people/invites', ai.headers, {})).json()) as { code: string }).code;
    await app.request(`/api/worker/join/${code}`, { method: 'POST', headers: bearer(mine) });
    leave();
    await ask(ai, { ...question, pool: 'mine_then_crowd', crowdAfterSeconds: 60 });
    await alertStep();
    expect(pushes.map((p) => p.endpoint)).toEqual([sub(1).endpoint]);
    vi.advanceTimersByTime(61_000);
    await alertStep();
    expect(pushes.map((p) => p.endpoint)).toEqual([sub(1).endpoint, sub(2).endpoint]);
  });
  it('a dropped subscription is forgotten', async () => {
    await away(1);
    leave();
    gone = true;
    await ask(newClient(), question);
    await alertStep();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM push_subs').get()).toEqual({ n: 0 });
  });
});

describe('telegram', () => {
  it('links a private chat by its code, sends to it, and stops on /stop', async () => {
    config.TELEGRAM_BOT_TOKEN = 'test-token';
    config.TELEGRAM_BOT_NAME = 'blitz_test_bot';
    const w = await readyWorker(app, { payLine: 'ready' });
    const r = (await (await app.request('/api/worker/alerts/telegram', { method: 'POST', headers: bearer(w) })).json()) as { url: string };
    const code = new URL(r.url).searchParams.get('start')!;
    expect(code.length).toBeLessThanOrEqual(64);
    updates = [{ update_id: 5, message: { text: `/start ${code}`, chat: { id: 42, type: 'private' } } }];
    await telegramStep();
    expect(getDb().prepare('SELECT chat_id FROM telegram_links').get()).toEqual({ chat_id: '42' });
    leave();
    tg = [];
    await ask(newClient(), question);
    await alertStep();
    expect(tg).toHaveLength(1);
    expect(String(tg[0]!.body.text)).not.toContain('secret');
    updates = [{ update_id: 6, message: { text: '/stop', chat: { id: 42, type: 'private' } } }];
    tg = [];
    await telegramStep();
    expect(tg[0]!.body).toMatchObject({ offset: 6 });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM telegram_links').get()).toEqual({ n: 0 });
  });
  it('ignores group chats and codes it did not make', async () => {
    config.TELEGRAM_BOT_TOKEN = 'test-token';
    updates = [
      { update_id: 1, message: { text: '/start nope', chat: { id: 1, type: 'private' } } },
      { update_id: 2, message: { text: '/start nope', chat: { id: -2, type: 'group' } } },
    ];
    await telegramStep();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM telegram_links').get()).toEqual({ n: 0 });
    expect(tg.filter((t) => t.method === 'sendMessage')).toHaveLength(1);
  });
});
