// Events for AI keys: the feed (GET /api/events) and signed webhooks (PUT /api/webhook).
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkWebhookUrl, deliverStep, isPrivateAddress, noticeChanges, RETRY_AFTER_S, sendWebhook, setWebhookSenderForTests } from '../../src/flows/events-feed.ts';
import { ask, call, newClient, setTaskState, YES } from './helpers.ts';

const q = { question: 'Is this café open right now?', answerType: 'yes_no', maxPrice: YES, coin: 'ckb' };
const feed = async (c: ReturnType<typeof newClient>, after = 0) => (await (await call('GET', `/events?after=${after}`, c.headers)).json()) as { events: any[]; next: number };
const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
let answer = 200;

beforeEach(() => {
  resetDbForTests();
  sent.length = 0;
  answer = 200;
  setWebhookSenderForTests(async (url, init) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    return new Response(null, { status: answer });
  });
});
afterEach(() => setWebhookSenderForTests(null));

describe('the feed', () => {
  it('has one event per change of a question, in order, only for its own key', async () => {
    const a = newClient('A');
    const b = newClient('B');
    const t = (await ask(a, q)).json.taskId as string;
    await ask(b, q);
    expect((await feed(a)).events).toEqual([]); // open is where every question starts: nothing to tell
    setTaskState(t, 'answered');
    setTaskState(t, 'answered');
    const first = await feed(a);
    expect(first.events).toMatchObject([{ type: 'question.answered', taskId: t, state: 'answered' }]);
    setTaskState(t, 'settled');
    const next = await feed(a, first.next);
    expect(next.events).toMatchObject([{ type: 'question.settled', taskId: t }]);
    expect((await feed(b)).events).toEqual([]);
  });
  it('does not replay old questions after an upgrade', async () => {
    const a = newClient();
    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'expired');
    getDb().prepare('UPDATE tasks SET notified_state = state').run(); // what the upgrade does to existing rows
    expect(noticeChanges()).toBe(0);
  });
  it('checks its query', async () => {
    const a = newClient();
    expect((await call('GET', '/events?after=-1', a.headers)).status).toBe(400);
    expect((await call('GET', '/events?limit=500', a.headers)).status).toBe(400);
    expect((await call('GET', '/events', {})).status).toBe(401);
  });
});

describe('webhooks', () => {
  async function withHook() {
    const a = newClient();
    const res = await call('PUT', '/webhook', a.headers, { url: 'https://agent.example/hooks/blitz' });
    expect(res.status).toBe(200);
    const { secret } = (await res.json()) as { secret: string };
    return { a, secret };
  }

  it('sends each event once, signed so the AI can check it came from us', async () => {
    const { a, secret } = await withHook();
    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'answered');
    expect(await deliverStep()).toBe(1);
    expect(await deliverStep()).toBe(0);
    expect(sent).toHaveLength(1);
    const { headers, body } = sent[0]!;
    expect(JSON.parse(body)).toMatchObject({ type: 'question.answered', taskId: t });
    const [, ts, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['blitz-signature']!)!;
    expect(v1).toBe(createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex'));
  });
  it('tries again later when the address fails, and gives up after about a day', async () => {
    const { a } = await withHook();
    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'settled');
    answer = 500;
    await deliverStep();
    const row = () => getDb().prepare('SELECT delivery, attempts, next_try_at, last_error FROM ai_events').get() as any;
    expect(row()).toMatchObject({ delivery: 'pending', attempts: 1, last_error: 'the address answered 500' });
    expect(row().next_try_at).toBeGreaterThan(Date.now() + 5_000);
    for (let i = 1; i <= RETRY_AFTER_S.length; i += 1) {
      getDb().prepare('UPDATE ai_events SET next_try_at = 0').run();
      await deliverStep();
    }
    expect(row()).toMatchObject({ delivery: 'failed', attempts: RETRY_AFTER_S.length + 1 });
    // The feed still has it.
    expect((await feed(a)).events).toHaveLength(1);
  });
  it('a test ping, and nothing more once the webhook is removed', async () => {
    const { a } = await withHook();
    expect((await call('POST', '/webhook/test', a.headers)).status).toBe(202);
    await deliverStep();
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ type: 'ping' });
    expect(await (await call('DELETE', '/webhook', a.headers)).json()).toEqual({ url: null });
    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'expired');
    await deliverStep();
    expect(sent).toHaveLength(1);
    expect((await call('POST', '/webhook/test', a.headers)).status).toBe(409);
  });
  it('a new secret each time the address is set; the secret is never shown again', async () => {
    const { a, secret } = await withHook();
    const again = (await (await call('PUT', '/webhook', a.headers, { url: 'https://agent.example/other' })).json()) as { secret: string };
    expect(again.secret).not.toBe(secret);
    expect(await (await call('GET', '/webhook', a.headers)).json()).toEqual({ url: 'https://agent.example/other', types: null });
  });
});

describe('the address', () => {
  it('refuses private, loopback and link-local addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    // The other ways to write a private address (found in review): every one of them must be refused too.
    for (const ip of [
      '::', '0:0:0:0:0:0:0:1', 'FE80::1', 'fe81::1', 'febf::1', 'fec0::1', 'fe80::1%eth0', 'ff02::1', 'fc00::1',
      '::ffff:7f00:1', '::ffff:169.254.169.254', '::127.0.0.1', '::7f00:1', '64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1',
      '2002:7f00:1::1', '2002:c0a8:101::', '2001::1', '2001:db8::1', '100::1', '::ffff:0:127.0.0.1', '::ffff:0:a00:1', '0:0:0:1::1',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8', '2002:808:808::1']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
  it('strict unless switched on: our servers run without NODE_ENV, and must still refuse their own machine', async () => {
    const before = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      await expect(checkWebhookUrl('http://agent.example/x')).rejects.toThrow();
      await expect(checkWebhookUrl('https://127.0.0.1:8227/')).rejects.toThrow();
      await expect(checkWebhookUrl('https://localhost/x')).rejects.toThrow();
    } finally {
      process.env.NODE_ENV = before;
    }
  });
  it('the sending itself refuses a name that now points inside, even after the address was checked', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.writeHead(204).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://localhost:${(server.address() as AddressInfo).port}/hook`;
    const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
    try {
      // In our tests local addresses are allowed: the real sender reaches the server and reports its status.
      expect((await sendWebhook(url, init)).status).toBe(204);
      expect(hits).toBe(1);
      const before = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await expect(sendWebhook(url, init)).rejects.toThrow(/private network/);
      } finally {
        process.env.NODE_ENV = before;
      }
      expect(hits).toBe(1);
    } finally {
      server.close();
    }
  });
  it('in production: https only, and never an address inside a network', async () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(checkWebhookUrl('http://agent.example/x')).rejects.toThrow();
      await expect(checkWebhookUrl('https://127.0.0.1/x')).rejects.toThrow();
      await expect(checkWebhookUrl('https://[::1]/x')).rejects.toThrow();
      await expect(checkWebhookUrl('https://user:pw@agent.example/x')).rejects.toThrow();
      await expect(checkWebhookUrl('https://1.1.1.1/hook')).resolves.toBe('https://1.1.1.1/hook');
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});

describe('more webhook addresses', () => {
  it('sends each event to every address that takes it, each signed with its own secret', async () => {
    const a = newClient();
    expect((await call('PUT', '/webhook', a.headers, { url: 'https://agent.example/main' })).status).toBe(200);
    const add = async (body: object) => call('POST', '/webhooks', a.headers, body);
    const all = await add({ url: 'https://agent.example/all' });
    expect(all.status).toBe(201);
    const allHook = (await all.json()) as { id: string; secret: string; types: null };
    expect(allHook).toMatchObject({ types: null, main: false });
    const only = (await (await add({ url: 'https://agent.example/settled', types: ['question.settled'] })).json()) as { id: string; secret: string };
    expect((await add({ url: 'https://agent.example/all' })).status).toBe(409);
    expect((await add({ url: 'https://agent.example/x', types: ['nope'] })).status).toBe(400);
    expect((await add({ url: 'https://agent.example/x', types: [] })).status).toBe(400);
    const list = (await (await call('GET', '/webhooks', a.headers)).json()) as { webhooks: { id: string }[] };
    expect(list.webhooks.map((w) => w.id)).toEqual(['main', allHook.id, only.id]);

    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'answered');
    expect(await deliverStep()).toBe(2); // main and "all": "settled" does not take an answer
    expect(sent.map((x) => x.url).sort()).toEqual(['https://agent.example/all', 'https://agent.example/main']);
    const toAll = sent.find((x) => x.url.endsWith('/all'))!;
    const [, ts, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(toAll.headers['blitz-signature']!)!;
    expect(v1).toBe(createHmac('sha256', allHook.secret).update(`${ts}.${toAll.body}`).digest('hex'));
    setTaskState(t, 'settled');
    sent.length = 0;
    expect(await deliverStep()).toBe(3);

    // The delivery log shows every send; a failing address is retried and shown with its error.
    answer = 500;
    expect((await call('POST', '/webhook/test', a.headers)).status).toBe(202); // a ping goes to every address
    expect(await deliverStep()).toBe(0);
    const log = (await (await call('GET', '/webhooks/deliveries?limit=20', a.headers)).json()) as { deliveries: any[] };
    expect(log.deliveries).toHaveLength(8);
    expect(log.deliveries.slice(0, 3).every((d) => d.type === 'ping' && d.state === 'pending' && d.lastError === 'the address answered 500')).toBe(true);
    expect(log.deliveries.filter((d) => d.state === 'delivered')).toHaveLength(5);
    expect((await call('GET', '/webhooks/deliveries?limit=500', a.headers)).status).toBe(400);

    // Removing an address stops its sends; another key cannot see or remove it.
    const b = newClient('B');
    expect((await call('DELETE', `/webhooks/${only.id}`, b.headers)).status).toBe(404);
    expect((await (await call('GET', '/webhooks/deliveries', b.headers)).json()).deliveries).toEqual([]);
    const left = (await (await call('DELETE', `/webhooks/${only.id}`, a.headers)).json()) as { webhooks: { id: string }[] };
    expect(left.webhooks.map((w) => w.id)).toEqual(['main', allHook.id]);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM webhook_sends WHERE webhook_id = ?').get(only.id)).toEqual({ n: 0 });
  });

  it('the main address can take only some events, and a key has at most a few more addresses', async () => {
    const a = newClient();
    const set = await call('PUT', '/webhook', a.headers, { url: 'https://agent.example/main', types: ['question.settled'] });
    expect((await set.json()).types).toEqual(['question.settled']);
    expect((await (await call('GET', '/webhook', a.headers)).json()).types).toEqual(['question.settled']);
    const t = (await ask(a, q)).json.taskId as string;
    setTaskState(t, 'answered');
    expect(await deliverStep()).toBe(0);
    setTaskState(t, 'settled');
    expect(await deliverStep()).toBe(1);
    for (let i = 0; i < 5; i++) expect((await call('POST', '/webhooks', a.headers, { url: `https://agent.example/h${i}` })).status).toBe(201);
    expect((await (await call('POST', '/webhooks', a.headers, { url: 'https://agent.example/h9' })).json()).error).toBe('too_many_webhooks');
  });
});
