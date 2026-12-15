// What happened to an AI key's questions: an ordered feed (GET /api/events) and, when the key has one, a signed
// webhook (PUT /api/webhook). RentAHuman's lesson: an agent should be told, not have to poll.
//
// One place notices changes: a ticker step compares each AI question's state with the last state its key was
// told about (tasks.notified_state). Nothing in the money paths has to remember to send an event, so none is
// missed and none is sent twice.
//
// Events are thin: type, question id, state, time. The answers are fetched with the key, so a webhook address
// that is wrong or leaked never receives an answer.
import { createHmac, randomBytes } from 'node:crypto';
import { lookup as lookupCb, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { AI_EVENT_TYPES, WEBHOOK_RULES, type AiEventType, type AiEventView, type DeliveryView, type WebhookView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';

const TYPE_OF_STATE: Record<string, AiEventType> = {
  answered: 'question.answered',
  settled: 'question.settled',
  expired: 'question.expired',
  cancelled: 'question.cancelled',
  no_agreement: 'question.no_agreement',
};

/** Retry after these many seconds: about a day in all, then we give up (the feed still has it). */
export const RETRY_AFTER_S = [10, 60, 300, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600];
const SEND_TIMEOUT_MS = 5_000;
const PER_RUN = 25;

// ---- noticing changes ----

/** Turns new question states into events. Returns how many it made. Runs on the ticker, and before a feed read. */
export function noticeChanges(): number {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.id, t.ai_client_id, t.state, t.answer_type FROM tasks t
       WHERE t.kind = 'ai' AND t.state IS NOT COALESCE(t.notified_state, 'open') ORDER BY t.created_at LIMIT 500`,
    )
    .all() as { id: string; ai_client_id: string; state: string; answer_type: string }[];
  const mark = db.prepare('UPDATE tasks SET notified_state = ? WHERE id = ?');
  let made = 0;
  db.transaction(() => {
    for (const r of rows) {
      // A written task is 'answered' when its time is up with pieces still to review: not an answer (work.submitted says that).
      const type = r.answer_type === 'text' && r.state === 'answered' ? undefined : TYPE_OF_STATE[r.state];
      if (type) {
        recordEvent(r.ai_client_id, type, r.id, r.state);
        made += 1;
      }
      mark.run(r.state, r.id);
    }
  })();
  return made;
}

/** An event that is not a change of state (new written work, an application, a message): stored and sent like the others. */
export function emitEvent(aiClientId: string, type: AiEventType, taskId: string | null): void {
  recordEvent(aiClientId, type, taskId, null);
}

/** Whether an address with this filter takes this event. A test ping always goes. */
const wants = (types: string | null, type: AiEventType): boolean => type === 'ping' || types === null || (JSON.parse(types) as string[]).includes(type);

/** Stores one event in the feed and queues it for every webhook address of the key that takes it. */
function recordEvent(aiClientId: string, type: AiEventType, taskId: string | null, state: string | null): number {
  const db = getDb();
  const c = db.prepare('SELECT webhook_url, webhook_types FROM ai_clients WHERE id = ?').get(aiClientId) as { webhook_url: string | null; webhook_types: string | null } | undefined;
  const main = !!c?.webhook_url && wants(c.webhook_types, type);
  const at = now();
  const id = Number(
    db.prepare('INSERT INTO ai_events (ai_client_id, type, task_id, state, at, delivery, next_try_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(aiClientId, type, taskId, state, at, main ? 'pending' : 'none', main ? at : null).lastInsertRowid,
  );
  const queue = db.prepare("INSERT INTO webhook_sends (event_id, webhook_id, state, next_try_at) VALUES (?, ?, 'pending', ?)");
  for (const h of db.prepare('SELECT id, types FROM webhooks WHERE ai_client_id = ?').all(aiClientId) as { id: string; types: string | null }[]) {
    if (wants(h.types, type)) queue.run(id, h.id, at);
  }
  return id;
}

// ---- the feed ----

export function eventsAfter(aiClientId: string, after: number, limit: number): AiEventView[] {
  noticeChanges();
  return (
    getDb()
      .prepare('SELECT id, type, task_id, state, at FROM ai_events WHERE ai_client_id = ? AND id > ? ORDER BY id LIMIT ?')
      .all(aiClientId, after, limit) as { id: number; type: AiEventType; task_id: string | null; state: string | null; at: number }[]
  ).map((e) => ({ id: e.id, type: e.type, taskId: e.task_id, state: e.state, at: e.at }));
}

// ---- the webhook address ----

/** Private, loopback and link-local addresses: a webhook must never make our server call inside a network. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number) as [number, number, number];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    // Read as its 8 numbers, so every way of writing an address is judged the same (fe80::1, FE80:0:0::1, ...).
    const w = ipv6Words(ip);
    if (!w) return true;
    const zeros = (from: number, to: number) => w.slice(from, to).every((x) => x === 0);
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    if (zeros(0, 5) && w[5] === 0xffff) return isPrivateAddress(v4(w[6]!, w[7]!)); // ::ffff:a.b.c.d, an IPv4 address
    if (w[0] === 0) return true; // 0::/16 (::, ::1, ::a.b.c.d, ::ffff:0:a.b.c.d): reserved, no public server there
    if (w[0] === 0x64 && w[1] === 0xff9b) return !zeros(2, 6) || isPrivateAddress(v4(w[6]!, w[7]!)); // NAT64 to IPv4
    if (w[0] === 0x2002) return isPrivateAddress(v4(w[1]!, w[2]!)); // 6to4 carries an IPv4 address
    if (w[0] === 0x2001 && (w[1] === 0 || w[1] === 0xdb8)) return true; // Teredo tunnels, documentation
    if (w[0] === 0x100 && zeros(1, 4)) return true; // discard-only
    return (w[0]! & 0xfe00) === 0xfc00 || (w[0]! & 0xffc0) === 0xfe80 || (w[0]! & 0xffc0) === 0xfec0 || (w[0]! & 0xff00) === 0xff00;
  }
  return true;
}

/** An IPv6 address as its 8 16-bit numbers (a zone like %eth0 dropped, a dotted IPv4 tail read as two). null if not one. */
function ipv6Words(ip: string): number[] | null {
  let x = ip.toLowerCase().split('%')[0]!;
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(x);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number];
    x = `${x.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = x.split('::');
  if (halves.length > 2) return null;
  const part = (s: string | undefined) => (s ? s.split(':') : []);
  const head = part(halves[0]);
  const rest = part(halves[1]);
  const words = halves.length === 2 ? [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest] : head;
  const n = words.map((s) => (/^[0-9a-f]{1,4}$/.test(s) ? parseInt(s, 16) : NaN));
  return n.length === 8 && n.every((y) => Number.isInteger(y)) ? n : null;
}

/**
 * Local addresses (and plain http) only in our tests or when switched on by hand for a developer's machine. Not by
 * default: the local testnet stack (ops/run-all.mjs) runs the engine without NODE_ENV set, and a webhook to
 * 127.0.0.1 there would reach the Fiber node. (A server installed with ops/deploy/systemd sets production.)
 */
const allowLocal = () => process.env.NODE_ENV === 'test' || process.env.BLITZ_WEBHOOK_ALLOW_LOCAL === '1';

/** Checks a webhook address. Throws a plain-words 400 when it cannot be used. */
export async function checkWebhookUrl(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.length > 500) fail(400, 'bad_url', 'url must be a web address of at most 500 characters.');
  let u: URL;
  try {
    u = new URL(raw as string);
  } catch {
    return fail(400, 'bad_url', 'url is not a web address.');
  }
  if (u.username || u.password) fail(400, 'bad_url', 'url must not contain a user name or password.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowLocal())) fail(400, 'bad_url', 'url must start with https://');
  if (!allowLocal()) {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (ips.length === 0) fail(400, 'bad_url', 'That address does not resolve.');
    if (ips.some(isPrivateAddress)) fail(400, 'bad_url', 'That address points inside a private network.');
  }
  return u.toString();
}

/** An event filter as given: undefined or null means every event. */
export function checkTypes(raw: unknown): AiEventType[] | null {
  if (raw === undefined || raw === null) return null;
  const known = new Set<string>(AI_EVENT_TYPES);
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > AI_EVENT_TYPES.length || raw.some((t) => typeof t !== 'string' || !known.has(t))) {
    return fail(400, 'bad_types', `types must be a list of event types: ${AI_EVENT_TYPES.join(', ')}.`);
  }
  return [...new Set(raw as AiEventType[])];
}

const newSecret = () => 'whsec_' + randomBytes(24).toString('base64url');

export function setWebhook(aiClientId: string, url: string, types: AiEventType[] | null = null): string {
  const secret = newSecret();
  getDb().prepare('UPDATE ai_clients SET webhook_url = ?, webhook_secret = ?, webhook_types = ? WHERE id = ?').run(url, secret, types ? JSON.stringify(types) : null, aiClientId);
  logEvent('webhook.set', {}, { aiClientId });
  return secret;
}

export function clearWebhook(aiClientId: string): void {
  const db = getDb();
  db.prepare('UPDATE ai_clients SET webhook_url = NULL, webhook_secret = NULL, webhook_types = NULL WHERE id = ?').run(aiClientId);
  // Nothing more goes out; the feed keeps every event.
  db.prepare("UPDATE ai_events SET delivery = 'none', next_try_at = NULL WHERE ai_client_id = ? AND delivery = 'pending'").run(aiClientId);
}

export function webhookOf(aiClientId: string): string | null {
  return (getDb().prepare('SELECT webhook_url FROM ai_clients WHERE id = ?').get(aiClientId) as { webhook_url: string | null } | undefined)?.webhook_url ?? null;
}
export function webhookTypesOf(aiClientId: string): AiEventType[] | null {
  const t = (getDb().prepare('SELECT webhook_types FROM ai_clients WHERE id = ?').get(aiClientId) as { webhook_types: string | null } | undefined)?.webhook_types ?? null;
  return t ? (JSON.parse(t) as AiEventType[]) : null;
}

// ---- more addresses ----

export function webhooksOf(aiClientId: string): WebhookView[] {
  const db = getDb();
  const main = webhookOf(aiClientId);
  const extra = db.prepare('SELECT id, url, types, created_at FROM webhooks WHERE ai_client_id = ? ORDER BY created_at').all(aiClientId) as { id: string; url: string; types: string | null; created_at: number }[];
  return [
    ...(main ? [{ id: 'main', url: main, types: webhookTypesOf(aiClientId), main: true, createdAt: null }] : []),
    ...extra.map((h) => ({ id: h.id, url: h.url, types: h.types ? (JSON.parse(h.types) as AiEventType[]) : null, main: false, createdAt: h.created_at })),
  ];
}

export function addWebhook(aiClientId: string, url: string, types: AiEventType[] | null): WebhookView & { secret: string } {
  const db = getDb();
  return db.transaction(() => {
    const rows = db.prepare('SELECT url FROM webhooks WHERE ai_client_id = ?').all(aiClientId) as { url: string }[];
    if (rows.length >= WEBHOOK_RULES.maxExtra) return fail(409, 'too_many_webhooks', `A key can have ${WEBHOOK_RULES.maxExtra} more addresses besides the main one. Remove one first.`);
    if (rows.some((r) => r.url === url) || webhookOf(aiClientId) === url) return fail(409, 'webhook_exists', 'That address is already one of yours.');
    const view = { id: 'wh_' + randomBytes(8).toString('base64url'), url, types, main: false, createdAt: now() };
    const secret = newSecret();
    db.prepare('INSERT INTO webhooks (id, ai_client_id, url, secret, types, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(view.id, aiClientId, url, secret, types ? JSON.stringify(types) : null, view.createdAt);
    logEvent('webhook.added', {}, { aiClientId });
    return { ...view, secret };
  })();
}

/** Removes an extra address and its sends ("main" is removed with DELETE /api/webhook). */
export function removeWebhook(aiClientId: string, id: string): void {
  const db = getDb();
  if (id === 'main') return clearWebhook(aiClientId);
  db.transaction(() => {
    if (db.prepare('DELETE FROM webhooks WHERE id = ? AND ai_client_id = ?').run(id, aiClientId).changes === 0) fail(404, 'not_found', 'No such webhook.');
    db.prepare('DELETE FROM webhook_sends WHERE webhook_id = ?').run(id);
  })();
}

/** The latest tries to send events, to every address, newest first: what was delivered, what is waiting, what failed. */
export function deliveriesOf(aiClientId: string, limit: number): DeliveryView[] {
  const db = getDb();
  const main = webhookOf(aiClientId);
  type Row = { id: number; type: AiEventType; at: number; state: DeliveryView['state']; attempts: number; last_error: string | null; next_try_at: number | null };
  const fromMain = (
    db
      .prepare("SELECT id, type, at, delivery AS state, attempts, last_error, next_try_at FROM ai_events WHERE ai_client_id = ? AND delivery != 'none' ORDER BY id DESC LIMIT ?")
      .all(aiClientId, limit) as Row[]
  ).map((r): DeliveryView => ({ eventId: r.id, type: r.type, webhookId: 'main', url: main, state: r.state, attempts: r.attempts, lastError: r.last_error, nextTryAt: r.next_try_at, at: r.at }));
  const fromExtra = (
    db
      .prepare(
        `SELECT e.id, e.type, e.at, s.state, s.attempts, s.last_error, s.next_try_at, w.id AS webhook_id, w.url FROM webhook_sends s
         JOIN ai_events e ON e.id = s.event_id JOIN webhooks w ON w.id = s.webhook_id WHERE w.ai_client_id = ? ORDER BY e.id DESC LIMIT ?`,
      )
      .all(aiClientId, limit) as (Row & { webhook_id: string; url: string })[]
  ).map((r): DeliveryView => ({ eventId: r.id, type: r.type, webhookId: r.webhook_id, url: r.url, state: r.state, attempts: r.attempts, lastError: r.last_error, nextTryAt: r.next_try_at, at: r.at }));
  return [...fromMain, ...fromExtra].sort((a, b) => b.eventId - a.eventId || a.webhookId.localeCompare(b.webhookId)).slice(0, limit);
}

/** A test event for every webhook address of the key. */
export function ping(aiClientId: string): number {
  if (webhooksOf(aiClientId).length === 0) fail(409, 'no_webhook', 'Set a webhook first: PUT /api/webhook { url }.');
  return recordEvent(aiClientId, 'ping', null, null);
}

// ---- sending ----

/** The signature header: t=<ms>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>. Same scheme as Stripe's. */
export function signature(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

type LookupDone = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * The address lookup a webhook call connects with. The address was checked when it was set and again just before
 * each send, but a name can be pointed somewhere else between that check and the connection (DNS rebinding): this
 * checks the very addresses the connection is about to use.
 */
export function webhookLookup(hostname: string, options: LookupOptions, done: LookupDone): void {
  lookupCb(hostname, { ...options, all: true }, (err, list) => {
    if (err) return done(err, options.all ? [] : '');
    if (list.length === 0 || (!allowLocal() && list.some((a) => isPrivateAddress(a.address)))) {
      return done(Object.assign(new Error('That address points inside a private network.'), { code: 'EPRIVATE' }), options.all ? [] : '');
    }
    if (options.all) return done(null, list);
    done(null, list[0]!.address, list[0]!.family);
  });
}

type Sender = (url: string, init: RequestInit) => Promise<Response>;

/** One POST, with the lookup above, no redirects followed, and only the status kept. */
export const sendWebhook: Sender = (url, init) =>
  new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = typeof init.body === 'string' ? init.body : '';
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(
      u,
      {
        method: 'POST',
        headers: { ...(init.headers as Record<string, string>), 'content-length': String(Buffer.byteLength(body)) },
        lookup: webhookLookup as never,
        agent: false, // a fresh connection each time, so every send goes through the lookup above
        signal: init.signal ?? undefined,
      },
      (res) => {
        res.resume(); // the body is not read: only whether it took the event
        const status = res.statusCode ?? 0;
        resolve(new Response(null, { status: status >= 200 && status <= 599 ? status : 502 }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });

let send: Sender = sendWebhook;
export function setWebhookSenderForTests(s: Sender | null): void {
  send = s ?? sendWebhook;
}

/** One try to send one event to one address. Returns null when it was taken, else what went wrong. */
async function tryOnce(url: string, secret: string, body: string, eventId: number): Promise<string | null> {
  try {
    // Checked again at each send: an address can be pointed somewhere else after it was set.
    await checkWebhookUrl(url);
    const res = await send(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Blitz-Webhooks/1', 'blitz-event-id': String(eventId), 'blitz-signature': signature(secret, body, now()) },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return res.status < 200 || res.status >= 300 ? `the address answered ${res.status}` : null;
  } catch (err) {
    const res = (err as { res?: Response }).res;
    return res ? ((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'address refused' : (err as Error).message || 'could not reach the address';
  }
}

type Due = { id: number; type: AiEventType; task_id: string | null; state: string | null; at: number; attempts: number; ai_client_id: string; url: string | null; secret: string | null };
const bodyOf = (e: Due) => JSON.stringify({ id: e.id, type: e.type, taskId: e.task_id, state: e.state, at: e.at } satisfies AiEventView);

/** Sends due webhook events, to the main address and the extra ones. Returns how many were delivered this run. */
export async function deliverStep(): Promise<number> {
  noticeChanges();
  const db = getDb();
  const at = now();
  const due = db
    .prepare(
      `SELECT e.id, e.type, e.task_id, e.state, e.at, e.attempts, e.ai_client_id, c.webhook_url AS url, c.webhook_secret AS secret
       FROM ai_events e JOIN ai_clients c ON c.id = e.ai_client_id
       WHERE e.delivery = 'pending' AND e.next_try_at <= ? ORDER BY e.next_try_at LIMIT ?`,
    )
    .all(at, PER_RUN) as Due[];
  const dueExtra = db
    .prepare(
      `SELECT e.id, e.type, e.task_id, e.state, e.at, s.attempts, e.ai_client_id, w.url, w.secret, w.id AS webhook_id
       FROM webhook_sends s JOIN ai_events e ON e.id = s.event_id JOIN webhooks w ON w.id = s.webhook_id
       WHERE s.state = 'pending' AND s.next_try_at <= ? ORDER BY s.next_try_at LIMIT ?`,
    )
    .all(at, PER_RUN) as (Due & { webhook_id: string })[];
  const mainResults = due.map(async (e) => {
    if (!e.url || !e.secret) {
      db.prepare("UPDATE ai_events SET delivery = 'none', next_try_at = NULL WHERE id = ?").run(e.id);
      return false;
    }
    const error = await tryOnce(e.url, e.secret, bodyOf(e), e.id);
    const attempts = e.attempts + 1;
    if (error === null) {
      db.prepare("UPDATE ai_events SET delivery = 'delivered', attempts = ?, next_try_at = NULL, last_error = NULL WHERE id = ?").run(attempts, e.id);
      return true;
    }
    const wait = RETRY_AFTER_S[attempts - 1];
    if (wait === undefined) {
      db.prepare("UPDATE ai_events SET delivery = 'failed', attempts = ?, next_try_at = NULL, last_error = ? WHERE id = ?").run(attempts, error.slice(0, 200), e.id);
      logEvent('webhook.gave_up', {}, { aiClientId: e.ai_client_id, eventId: e.id, error: error.slice(0, 200) });
    } else {
      db.prepare('UPDATE ai_events SET attempts = ?, next_try_at = ?, last_error = ? WHERE id = ?').run(attempts, now() + wait * 1000, error.slice(0, 200), e.id);
    }
    return false;
  });
  const extraResults = dueExtra.map(async (e) => {
    const error = await tryOnce(e.url!, e.secret!, bodyOf(e), e.id);
    const attempts = e.attempts + 1;
    const where = 'WHERE event_id = ? AND webhook_id = ?';
    if (error === null) {
      db.prepare(`UPDATE webhook_sends SET state = 'delivered', attempts = ?, next_try_at = NULL, last_error = NULL ${where}`).run(attempts, e.id, e.webhook_id);
      return true;
    }
    const wait = RETRY_AFTER_S[attempts - 1];
    if (wait === undefined) {
      db.prepare(`UPDATE webhook_sends SET state = 'failed', attempts = ?, next_try_at = NULL, last_error = ? ${where}`).run(attempts, error.slice(0, 200), e.id, e.webhook_id);
      logEvent('webhook.gave_up', {}, { aiClientId: e.ai_client_id, eventId: e.id, error: error.slice(0, 200) });
    } else {
      db.prepare(`UPDATE webhook_sends SET attempts = ?, next_try_at = ?, last_error = ? ${where}`).run(attempts, now() + wait * 1000, error.slice(0, 200), e.id, e.webhook_id);
    }
    return false;
  });
  const results = await Promise.all([...mainResults, ...extraResults]);
  return results.filter(Boolean).length;
}
