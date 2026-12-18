// Telling a person that work is waiting while they are not on the page. Two ways, both chosen by the person:
// a notification from their browser (Web Push) and a message from our Telegram bot. The text never carries the
// question (it may be private): it says there is a task, what it pays, and where to open it.
//
// Pay still arrives only while the page is open (Fiber needs the wallet running), so an alert brings the person to
// the page; it never pays or answers anything by itself.
import { randomBytes } from 'node:crypto';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';
import { ALERT_RULES, type AlertsRes } from '../contract.ts';
import { PAY } from '../coin.ts';
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { levelOfWorker, mayTakePhotoTasks } from '../accounts/levels.ts';
import { isMember } from '../accounts/group.ts';
import { syncedRecently } from '../accounts/presence.ts';
import { workerLanguages } from '../accounts/views.ts';
import { isInside, positionOf } from '../accounts/position.ts';

const DAY_MS = 24 * 3_600_000;

// ---------------------------------------------------------------------------------------------
// Where a browser may ask us to send. The address comes from the person's page, and our server calls it, so it
// must be one of the browser makers' push services: anything else could point us at our own network.
// ---------------------------------------------------------------------------------------------
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function isPushEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 1000) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && u.port === '' && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

const B64URL = /^[A-Za-z0-9_-]{8,200}={0,2}$/;

/** Our server's push keys: from the settings, or made once and kept in the database. */
export function vapidKeys(): { publicKey: string; privateKey: string } {
  const db = getDb();
  const get = () => db.prepare("SELECT value FROM settings WHERE key = 'vapid'").get() as { value: string } | undefined;
  if (!get()) db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(generateVAPIDKeys()));
  return JSON.parse(get()!.value) as { publicKey: string; privateKey: string };
}

// ---------------------------------------------------------------------------------------------
// What a person chose
// ---------------------------------------------------------------------------------------------

export function alertsOf(w: WorkerRow): AlertsRes {
  const db = getDb();
  return {
    pushKey: vapidKeys().publicKey,
    pushDevices: (db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE worker_id = ?').get(w.id) as { n: number }).n,
    telegram: {
      available: config.TELEGRAM_BOT_TOKEN !== '' && config.TELEGRAM_BOT_NAME !== '',
      linked: db.prepare('SELECT 1 FROM telegram_links WHERE worker_id = ?').get(w.id) !== undefined,
    },
  };
}

export function subscribePush(w: WorkerRow, body: Record<string, unknown>): AlertsRes {
  const { endpoint, keys } = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!isPushEndpoint(endpoint)) return fail(422, 'bad_url', 'This browser uses a notification service we do not know.');
  if (typeof keys?.p256dh !== 'string' || typeof keys.auth !== 'string' || !B64URL.test(keys.p256dh) || !B64URL.test(keys.auth)) {
    return fail(400, 'bad_request', 'The notification details are not complete.');
  }
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO push_subs (endpoint, worker_id, p256dh, auth, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET worker_id = excluded.worker_id, p256dh = excluded.p256dh, auth = excluded.auth`,
    ).run(endpoint, w.id, keys.p256dh, keys.auth, now());
    // A few devices each: the oldest go first.
    db.prepare('DELETE FROM push_subs WHERE worker_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE worker_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)')
      .run(w.id, w.id, ALERT_RULES.devices);
  })();
  return alertsOf(w);
}

export function unsubscribePush(w: WorkerRow, body: Record<string, unknown>): AlertsRes {
  if (typeof body.endpoint === 'string') getDb().prepare('DELETE FROM push_subs WHERE worker_id = ? AND endpoint = ?').run(w.id, body.endpoint);
  return alertsOf(w);
}

/** A link that opens our bot and ties that chat to this person. */
export function telegramLink(w: WorkerRow): { url: string } {
  if (config.TELEGRAM_BOT_TOKEN === '' || config.TELEGRAM_BOT_NAME === '') return fail(404, 'not_found', 'Telegram alerts are not switched on here.');
  const db = getDb();
  const code = randomBytes(18).toString('base64url');
  db.prepare('DELETE FROM telegram_codes WHERE worker_id = ? OR at < ?').run(w.id, now() - ALERT_RULES.telegramCodeMs);
  db.prepare('INSERT INTO telegram_codes (code, worker_id, at) VALUES (?, ?, ?)').run(code, w.id, now());
  return { url: `https://t.me/${config.TELEGRAM_BOT_NAME}?start=${code}` };
}

export function unlinkTelegram(w: WorkerRow): AlertsRes {
  getDb().prepare('DELETE FROM telegram_links WHERE worker_id = ?').run(w.id);
  return alertsOf(w);
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

export interface Sender {
  push(sub: { endpoint: string; p256dh: string; auth: string }, payload: string, ttlSeconds: number): Promise<'sent' | 'gone' | 'failed'>;
  telegram(method: 'sendMessage' | 'getUpdates', body: Record<string, unknown>): Promise<unknown>;
}

const contact = () => (config.SITE_URL.startsWith('https://') ? config.SITE_URL : 'mailto:alerts@blitz.invalid');

const realSender: Sender = {
  async push(sub, payload, ttlSeconds) {
    try {
      await sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        TTL: ttlSeconds,
        urgency: 'high',
        timeout: 10_000,
        vapidDetails: { subject: contact(), ...vapidKeys() },
      });
      return 'sent';
    } catch (e) {
      // 404 and 410: the browser dropped this subscription.
      return e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410) ? 'gone' : 'failed';
    }
  },
  async telegram(method, body) {
    const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35_000),
    });
    const json = (await res.json()) as { ok?: boolean; result?: unknown; error_code?: number };
    // The token is part of the address: it is never written into an error.
    if (!json.ok) throw new Error(`Telegram ${method} refused (${json.error_code ?? res.status})`);
    return json.result;
  },
};

let sender: Sender = realSender;
export const setSenderForTests = (s: Sender | null): void => { sender = s ?? realSender; };

interface OpenAsk {
  id: string;
  ai_client_id: string;
  price: number;
  language: string | null;
  photo: number;
  near_lat: number | null;
  near_lng: number | null;
  near_radius_m: number | null;
  min_level: number;
  apply_first: number;
  workers_needed: number;
  crowd_at: number | null;
  country: string | null;
  pool: string | null;
  expires_at: number | null;
  alerted: number;
}

/** 0: nobody told yet. 1: the asker's own people (or everyone) told. 2: the crowd told too (mine_then_crowd). */
const roundDue = (t: OpenAsk, at: number): number | null => {
  if (t.alerted === 0) return 1;
  if (t.alerted === 1 && t.crowd_at !== null && t.crowd_at <= at) return 2;
  return null;
};

/** People to tell about this question: fit it as their task list would, are not on the page, and chose alerts. */
function whoToTell(t: OpenAsk, round: number, at: number): string[] {
  const db = getDb();
  // A group question goes by who is in the group now; a question for chosen people by its invitations.
  const invited = (t.pool !== null
    ? (db.prepare('SELECT worker_id FROM ai_members WHERE ai_client_id = ?').all(t.ai_client_id) as { worker_id: string }[])
    : (db.prepare('SELECT worker_id FROM task_invites WHERE task_id = ?').all(t.id) as { worker_id: string }[])
  ).map((r) => r.worker_id);
  const crowdOpen = t.pool === null ? invited.length === 0 || t.apply_first === 1 : t.crowd_at !== null && t.crowd_at <= at;
  const rows = db
    .prepare(
      `SELECT w.id, w.languages, w.judge_code, w.is_demo,
              (SELECT MAX(at) FROM alert_log l WHERE l.worker_id = w.id) AS last,
              (SELECT COUNT(*) FROM alert_log l WHERE l.worker_id = w.id AND l.at > ?) AS today
       FROM workers w
       WHERE w.test_state = 'passed' AND w.blocked = 0 AND w.is_demo = 0 AND w.channel_state = 'ready'
         AND (EXISTS (SELECT 1 FROM push_subs s WHERE s.worker_id = w.id) OR EXISTS (SELECT 1 FROM telegram_links tl WHERE tl.worker_id = w.id))
         AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = ? AND a.worker_id = w.id)
         AND NOT EXISTS (SELECT 1 FROM alert_log l WHERE l.worker_id = w.id AND l.task_id = ?)
         AND NOT EXISTS (SELECT 1 FROM task_reports r WHERE r.task_id = ? AND r.worker_id = w.id)
         AND NOT EXISTS (SELECT 1 FROM ai_marks m WHERE m.ai_client_id = ? AND m.worker_id = w.id AND m.mark = 'blocked')
         AND (? = 1 OR w.id IN (SELECT value FROM json_each(?)))
         AND (? IS NULL OR ? IN (SELECT value FROM json_each(w.languages)))
         AND (? IS NULL OR w.country = ?)
       ORDER BY w.last_seen_at DESC`,
    )
    .all(at - DAY_MS, t.id, t.id, t.id, t.ai_client_id, crowdOpen ? 1 : 0, JSON.stringify(invited), t.language, t.language, t.country, t.country) as { id: string; languages: string; judge_code: string | null; is_demo: number; last: number | null; today: number }[];
  const place = t.near_lat === null || t.near_lng === null || t.near_radius_m === null ? null : { lat: t.near_lat, lng: t.near_lng, radiusM: t.near_radius_m };
  const fits = rows.filter((w) => {
    if (syncedRecently(w.id, at)) return false; // their open page shows it already
    if (w.last !== null && at - w.last < ALERT_RULES.everyMs) return false;
    if (w.today >= ALERT_RULES.perDay) return false;
    // Round 2 adds the crowd: the group was told in round 1.
    if (round === 2 ? invited.includes(w.id) : !crowdOpen && !invited.includes(w.id)) return false;
    if (t.language !== null && !(workerLanguages(w as never) as string[]).includes(t.language)) return false;
    const level = levelOfWorker(w.id);
    if (t.min_level > level) return false;
    if (t.photo === 1 && !mayTakePhotoTasks(w as never, level) && !isMember(t.ai_client_id, w.id)) return false;
    // Where they were is only known for a few minutes; someone away from the page has none, so is told anyway.
    if (place) {
      const pos = positionOf(w.id, at);
      if (pos && !isInside(pos, place)) return false;
    }
    return true;
  });
  return fits.slice(0, Math.max(ALERT_RULES.atLeast, t.workers_needed * ALERT_RULES.perPlace)).map((w) => w.id);
}

/** The amount as screens count it, for a short message. */
const payWords = (units: number) => `${Number((units / PAY.screen.per).toFixed(8))} ${PAY.screen.short}`;

async function tell(workerId: string, t: OpenAsk, at: number): Promise<void> {
  const db = getDb();
  // Written down first: a slow or failing service must not make us send the same alert again and again.
  db.prepare('INSERT INTO alert_log (worker_id, task_id, at) VALUES (?, ?, ?)').run(workerId, t.id, at);
  const url = `${config.SITE_URL.replace(/\/+$/, '')}/tasks`;
  const text = `A task is waiting on Blitz. It pays ${payWords(t.price)}.`;
  const ttl = t.expires_at === null ? 600 : Math.max(30, Math.min(3600, Math.round((t.expires_at - at) / 1000)));
  const subs = db.prepare('SELECT endpoint, p256dh, auth FROM push_subs WHERE worker_id = ?').all(workerId) as { endpoint: string; p256dh: string; auth: string }[];
  for (const s of subs) {
    const result = await sender.push(s, JSON.stringify({ title: 'Blitz', body: text, url }), ttl);
    if (result === 'gone') db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint);
  }
  const chat = db.prepare('SELECT chat_id FROM telegram_links WHERE worker_id = ?').get(workerId) as { chat_id: string } | undefined;
  if (chat && config.TELEGRAM_BOT_TOKEN !== '') {
    try {
      await sender.telegram('sendMessage', { chat_id: chat.chat_id, text: `${text}\n${url}\nSend /stop to end these messages.` });
    } catch (e) {
      console.warn(`[alerts] ${(e as Error).message}`);
    }
  }
}

/** One pass of the alerts lane. */
export async function alertStep(): Promise<void> {
  const db = getDb();
  const at = now();
  const tasks = db
    .prepare(
      `SELECT id, ai_client_id, price, language, photo, near_lat, near_lng, near_radius_m, min_level, apply_first, workers_needed, crowd_at, country, pool, expires_at, alerted
       FROM tasks WHERE kind = 'ai' AND state = 'open' AND hidden = 0 AND paused = 0 AND coin = ?
         AND (expires_at IS NULL OR expires_at > ?) AND (alerted = 0 OR (alerted = 1 AND crowd_at IS NOT NULL AND crowd_at <= ?))
       ORDER BY created_at LIMIT 20`,
    )
    .all(PAY.id, at, at) as OpenAsk[];
  for (const t of tasks) {
    const round = roundDue(t, at);
    if (round === null) continue;
    db.prepare('UPDATE tasks SET alerted = ? WHERE id = ?').run(round, t.id);
    const people = whoToTell(t, round, at);
    for (const id of people) await tell(id, t, now());
    if (people.length > 0) logEvent('alerts.sent', { taskId: t.id }, { people: people.length, round });
  }
}

interface Update { update_id: number; message?: { text?: string; chat?: { id?: number; type?: string } } }

/** Reads what people sent the bot: /start <code> ties a chat to a person, /stop ends the messages. */
export async function telegramStep(): Promise<void> {
  if (config.TELEGRAM_BOT_TOKEN === '') return;
  const db = getDb();
  const offset = Number((db.prepare("SELECT value FROM settings WHERE key = 'telegram_offset'").get() as { value: string } | undefined)?.value ?? 0);
  const updates = (await sender.telegram('getUpdates', { offset, timeout: ALERT_RULES.telegramPollSeconds, allowed_updates: ['message'] })) as Update[];
  for (const u of updates) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('telegram_offset', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(u.update_id + 1));
    const chat = u.message?.chat;
    // A group chat would tell strangers about one person's work: private chats only.
    if (!chat?.id || chat.type !== 'private') continue;
    const chatId = String(chat.id);
    const [command, code] = (u.message?.text ?? '').trim().split(/\s+/);
    let reply = 'Open Blitz and press "Telegram" under alerts to link this chat.';
    if (command === '/stop') {
      db.prepare('DELETE FROM telegram_links WHERE chat_id = ?').run(chatId);
      reply = 'Done. No more messages.';
    } else if (command === '/start' && code) {
      const row = db.prepare('SELECT worker_id FROM telegram_codes WHERE code = ? AND at > ?').get(code, now() - ALERT_RULES.telegramCodeMs) as { worker_id: string } | undefined;
      const other = row && (db.prepare('SELECT 1 FROM telegram_links WHERE chat_id = ? AND worker_id != ?').get(chatId, row.worker_id) !== undefined);
      if (other) {
        // Someone else's link, opened by mistake or on purpose, must not take this chat away from its owner.
        reply = 'This chat is already linked to another Blitz wallet. Send /stop first, then open the new link.';
      } else if (row) {
        const address = (db.prepare('SELECT address FROM workers WHERE id = ?').get(row.worker_id) as { address: string }).address;
        db.transaction(() => {
          db.prepare('DELETE FROM telegram_codes WHERE code = ?').run(code);
          db.prepare('DELETE FROM telegram_links WHERE chat_id = ?').run(chatId);
          db.prepare('INSERT INTO telegram_links (worker_id, chat_id, at) VALUES (?, ?, ?) ON CONFLICT(worker_id) DO UPDATE SET chat_id = excluded.chat_id').run(row.worker_id, chatId, now());
        })();
        reply = `Linked to the Blitz wallet ending ${address.slice(-6)}. You will get a message when a task is waiting. If that is not your wallet, send /stop.`;
      } else reply = 'That link is old. Make a new one in Blitz.';
    }
    try {
      await sender.telegram('sendMessage', { chat_id: chatId, text: reply });
    } catch (e) {
      console.warn(`[alerts] ${(e as Error).message}`);
    }
  }
}

