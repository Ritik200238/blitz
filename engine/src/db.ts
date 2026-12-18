// One SQLite file. better-sqlite3 is synchronous, so a transaction can never interleave with another request.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { SCHEMA } from './schema.ts';
import { forwardFee } from './util.ts';

let db: Database.Database | undefined;

export function getDb(): Database.Database {
  if (db) return db;
  if (config.DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(config.DB_PATH)), { recursive: true });
  db = new Database(config.DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  upgrade(db);
  return db;
}

/**
 * Columns added after the first release. CREATE TABLE IF NOT EXISTS leaves an existing table as it was,
 * so each one is added here when it is missing. Old rows were all in CKB.
 */
function upgrade(d: Database.Database): void {
  const add = (table: string, column: string, def: string) => {
    const cols = d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.some((c) => c.name === column)) return false;
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
    return true;
  };
  add('tasks', 'coin', "TEXT NOT NULL DEFAULT 'ckb'");
  add('payments', 'coin', "TEXT NOT NULL DEFAULT 'ckb'");
  add('workers', 'channel_coin', 'TEXT');
  add('judge_codes', 'coin', "TEXT NOT NULL DEFAULT 'ckb'");
  // The coin a worker's starting CKB was sized for (null: before coins existed, i.e. a CKB pay line).
  add('workers', 'coins_coin', 'TEXT');
  // Prepaid AI keys: the key pays from a balance and our hub pays the workers (flows/prepaid.ts).
  add('ai_clients', 'prepaid', 'INTEGER NOT NULL DEFAULT 0');
  // Invite links (share a link, see how many came by it): each worker's own code, and who invited them.
  add('workers', 'invite_code', 'TEXT');
  add('workers', 'invited_by', 'TEXT');
  d.exec("UPDATE workers SET invite_code = lower(hex(randomblob(5))) WHERE invite_code IS NULL");
  // Two random codes matching is very unlikely, but the unique index below would then stop the server: re-roll.
  for (let i = 0; i < 5; i++) {
    const again = d
      .prepare(
        "UPDATE workers SET invite_code = lower(hex(randomblob(5))) WHERE invite_code IS NOT NULL AND rowid NOT IN (SELECT MIN(rowid) FROM workers WHERE invite_code IS NOT NULL GROUP BY invite_code)",
      )
      .run();
    if (again.changes === 0) break;
  }
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS workers_invite_code ON workers(invite_code)');
  // How a question was asked: 1 = by a prepaid key, so its answers are paid by our hub and charged to the key.
  add('tasks', 'prepaid', 'INTEGER NOT NULL DEFAULT 0');
  // Native-speaker tasks and sign-offs (contract.ts LANGUAGES, AskPurpose).
  add('tasks', 'language', 'TEXT');
  add('tasks', 'purpose', "TEXT NOT NULL DEFAULT 'question'");
  add('workers', 'languages', "TEXT NOT NULL DEFAULT '[]'");
  // Photo proof and near-a-place tasks (contract.ts PHOTO_RULES, NEAR_RULES).
  add('tasks', 'photo', 'INTEGER NOT NULL DEFAULT 0');
  add('tasks', 'near_lat', 'REAL');
  add('tasks', 'near_lng', 'REAL');
  add('tasks', 'near_radius_m', 'INTEGER');
  add('answers', 'photo_id', 'TEXT');
  // Distance from the place, rounded (NEAR_RULES.roundM). The person's position itself is never stored.
  add('answers', 'distance_m', 'INTEGER');
  // A standing question: our own starter tasks stay open for good, and each person answers each one once,
  // so the next visitor never finds an empty list. Everything else closes when it is answered.
  add('tasks', 'standing', 'INTEGER NOT NULL DEFAULT 0');
  // Trust level a task needs (accounts/levels.ts). Above 1: better paid, only our own tasks.
  add('tasks', 'min_level', 'INTEGER NOT NULL DEFAULT 1');
  // Minutes the worker's clock is ahead of UTC, from their page, so "today" is their day.
  add('workers', 'utc_offset_min', 'INTEGER NOT NULL DEFAULT 0');
  // "Buy until sure" (checks/confidence.ts). need_confidence: how sure the AI asked to be (null: not such a
  // question). max_workers: the most people its budget pays for. answers_wanted: how many answers we are
  // collecting right now. confidence / confidence_reached: how it ended.
  add('tasks', 'need_confidence', 'REAL');
  add('tasks', 'max_workers', 'INTEGER');
  add('tasks', 'answers_wanted', 'INTEGER');
  add('tasks', 'confidence', 'REAL');
  add('tasks', 'confidence_reached', 'INTEGER');
  add('tasks', 'asked', 'INTEGER');
  // The receipt shows the maths: how sure the answers were after each decision ([{answers, confidence}], JSON),
  // and the skill each answer was weighed with when the question closed.
  add('tasks', 'confidence_steps', 'TEXT');
  add('answers', 'skill_used', 'REAL');
  // A retried ask call with the same key gets the first question back (flows/ask.ts).
  add('tasks', 'idempotency_key', 'TEXT');
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_idempotency ON tasks(ai_client_id, idempotency_key) WHERE idempotency_key IS NOT NULL');
  // Our fee per paid answer of this question, in units (flows/fee.ts). 0: none.
  add('tasks', 'fee', 'INTEGER NOT NULL DEFAULT 0');
  // Events for AI keys (flows/events-feed.ts): the last state a key was told about. A new column starts at each
  // task's current state, so an upgrade does not replay the whole history as new events.
  if (add('tasks', 'notified_state', 'TEXT')) d.exec("UPDATE tasks SET notified_state = state WHERE kind = 'ai'");
  d.exec("CREATE INDEX IF NOT EXISTS tasks_unnotified ON tasks(created_at) WHERE kind = 'ai' AND state IS NOT COALESCE(notified_state, 'open')");
  add('ai_clients', 'webhook_url', 'TEXT');
  add('ai_clients', 'webhook_secret', 'TEXT');
  // The people directory (accounts/people.ts): a public handle that is not the account id, and a person's choice
  // to be listed at all. Ratings an AI gave paid answers (stars only).
  add('workers', 'handle', 'TEXT');
  add('workers', 'listed', 'INTEGER NOT NULL DEFAULT 1');
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS workers_handle ON workers(handle) WHERE handle IS NOT NULL');
  d.exec(`CREATE TABLE IF NOT EXISTS ratings (
    payment_id TEXT PRIMARY KEY,
    worker_id TEXT NOT NULL,
    ai_client_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    at INTEGER NOT NULL
  )`);
  d.exec('CREATE INDEX IF NOT EXISTS ratings_worker ON ratings(worker_id)');
  // Asking chosen people only (AskReq.only): the people a question is shown to.
  d.exec('CREATE TABLE IF NOT EXISTS task_invites (task_id TEXT NOT NULL, worker_id TEXT NOT NULL, PRIMARY KEY (task_id, worker_id))');
  // More webhook addresses for one AI key, each with an event filter, and each event's sends to them (events-feed.ts).
  // The main address stays on ai_clients (webhook_url) with its sends on ai_events, as before.
  add('ai_clients', 'webhook_types', 'TEXT');
  // A person's opt-in place and the services they offer (accounts/profile.ts).
  add('workers', 'country', 'TEXT');
  add('workers', 'city', 'TEXT');
  d.exec(`CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    worker_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    rate INTEGER NOT NULL,
    per TEXT NOT NULL CHECK (per IN ('task', 'hour')),
    at INTEGER NOT NULL
  )`);
  d.exec('CREATE INDEX IF NOT EXISTS services_worker ON services(worker_id)');
  // An account's extra API keys: each named, sharing the account and its balance, switched off on its own (flows/keys.ts).
  d.exec(`CREATE TABLE IF NOT EXISTS ai_keys (
    id TEXT PRIMARY KEY,
    ai_client_id TEXT NOT NULL,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  )`);
  d.exec('CREATE INDEX IF NOT EXISTS ai_keys_client ON ai_keys(ai_client_id)');
  // The AI's keep/drop marks on a job's photos (flows/job-photos.ts).
  d.exec(`CREATE TABLE IF NOT EXISTS photo_picks (
    task_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    pick TEXT NOT NULL CHECK (pick IN ('keep', 'drop')),
    at INTEGER NOT NULL,
    PRIMARY KEY (task_id, sha256)
  )`);
  // A repeating job (flows/repeat.ts): every run carries its series (the first run's id); the first run keeps the
  // rule, the request to post again, and whether it was stopped.
  add('tasks', 'series_id', 'TEXT');
  d.exec(`CREATE TABLE IF NOT EXISTS job_series (
    id TEXT PRIMARY KEY,
    ai_client_id TEXT NOT NULL,
    every_days INTEGER NOT NULL,
    monthly_max INTEGER,
    body TEXT NOT NULL,
    next_at INTEGER NOT NULL,
    stopped_at INTEGER,
    last_skip TEXT,
    created_at INTEGER NOT NULL
  )`);
  add('job_series', 'key_id', 'TEXT');
  add('job_series', 'skips', 'INTEGER NOT NULL DEFAULT 0');
  // Which of the account's extra keys posted a task (null: the main key), so switching a key off can stop its repeats.
  add('tasks', 'key_id', 'TEXT');
  // Problems sent to our team by an AI key or a person (flows/support.ts).
  d.exec(`CREATE TABLE IF NOT EXISTS support_reports (
    id TEXT PRIMARY KEY,
    ai_client_id TEXT,
    worker_id TEXT,
    task_id TEXT,
    message TEXT NOT NULL,
    at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed'))
  )`);
  // An AI key's own spending limits (flows/limits.ts): null = none.
  add('ai_clients', 'limit_per_task', 'INTEGER');
  // Set once balance.low was sent, cleared when the balance is back above it (flows/low-balance.ts).
  add('ai_clients', 'low_alerted', 'INTEGER NOT NULL DEFAULT 0');
  add('ai_clients', 'limit_per_day', 'INTEGER');
  d.exec(`CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY,
    ai_client_id TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    types TEXT,
    created_at INTEGER NOT NULL
  )`);
  d.exec('CREATE INDEX IF NOT EXISTS webhooks_client ON webhooks(ai_client_id)');
  d.exec(`CREATE TABLE IF NOT EXISTS webhook_sends (
    event_id INTEGER NOT NULL,
    webhook_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try_at INTEGER,
    last_error TEXT,
    PRIMARY KEY (event_id, webhook_id)
  )`);
  d.exec("CREATE INDEX IF NOT EXISTS webhook_sends_due ON webhook_sends(next_try_at) WHERE state = 'pending'");
  // A person's ask for more time on a job (flows/more-time.ts). extended_ms: time added to their deadline so far
  // (started_at moves forward by it; the time they worked is still counted from their real start).
  d.exec(`CREATE TABLE IF NOT EXISTS time_asks (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    answer_id TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    note TEXT,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'declined')),
    at INTEGER NOT NULL,
    decided_at INTEGER
  )`);
  d.exec('CREATE INDEX IF NOT EXISTS time_asks_task ON time_asks(task_id)');
  add('answers', 'extended_ms', 'INTEGER NOT NULL DEFAULT 0');
  // An AI's own list of people (accounts/people.ts): favourites to ask again, and people it blocked from its work.
  d.exec(`CREATE TABLE IF NOT EXISTS ai_marks (
    ai_client_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('favourite', 'blocked')),
    at INTEGER NOT NULL,
    PRIMARY KEY (ai_client_id, worker_id)
  )`);
  // Written work (flows/work.ts): the AI's redo or reject note on an answer, applications, chat, disputes.
  add('tasks', 'apply_first', 'INTEGER NOT NULL DEFAULT 0');
  add('answers', 'review_note', 'TEXT');
  add('answers', 'reviewed_at', 'INTEGER');
  add('answers', 'redone', 'INTEGER NOT NULL DEFAULT 0');
  // The one rewrite an AI asked for: its note and the first version, kept for a dispute (review_note is replaced).
  add('answers', 'redo_note', 'TEXT');
  add('answers', 'first_text', 'TEXT');
  d.exec(`CREATE TABLE IF NOT EXISTS work_applications (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, worker_id TEXT NOT NULL, pitch TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting', at INTEGER NOT NULL, UNIQUE (task_id, worker_id))`);
  d.exec(`CREATE TABLE IF NOT EXISTS work_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, worker_id TEXT NOT NULL,
    sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)`);
  d.exec('CREATE INDEX IF NOT EXISTS work_messages_thread ON work_messages(task_id, worker_id, id)');
  d.exec(`CREATE TABLE IF NOT EXISTS work_disputes (
    answer_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, worker_id TEXT NOT NULL, why TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', decided_note TEXT, at INTEGER NOT NULL, decided_at INTEGER)`);
  // Jobs (flows/jobs.ts). job: the JobSpec as JSON. claim_ms: how long a start holds a place (null: the usual).
  // hold_total: everything the job can pay, fees included, held from the prepaid balance (null: worked out from the
  // price, as for a question). paused: hidden from new people. A paid extra (a tip, a check-in's pay, a bonus, an
  // expense) is its own small settled task: item says which, parent_task_id names the job or question it is for.
  add('tasks', 'job', 'TEXT');
  add('tasks', 'claim_ms', 'INTEGER');
  add('tasks', 'hold_total', 'INTEGER');
  add('tasks', 'paused', 'INTEGER NOT NULL DEFAULT 0');
  add('tasks', 'parent_task_id', 'TEXT');
  add('tasks', 'item', 'TEXT');
  d.exec('CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_task_id) WHERE parent_task_id IS NOT NULL');
  // A job's proof besides the text (link, checklist, answers, bonus claims) as JSON; its photos point at the answer.
  add('answers', 'proof', 'TEXT');
  // A shift ended early, by the person or the AI: no more check-ins.
  add('answers', 'shift_ended_at', 'INTEGER');
  // A panel vote: a link per option (JSON, same order as options), whether people add a reason, and the reason.
  add('tasks', 'option_links', 'TEXT');
  add('tasks', 'ask_reason', 'INTEGER NOT NULL DEFAULT 0');
  add('answers', 'reason', 'TEXT');
  add('tasks', 'panel', 'INTEGER NOT NULL DEFAULT 0');
  add('tasks', 'stop_when_clear', 'INTEGER NOT NULL DEFAULT 0');
  add('work_applications', 'answers', 'TEXT');
  d.exec(`CREATE TABLE IF NOT EXISTS job_checkins (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, worker_id TEXT NOT NULL, answer_id TEXT NOT NULL, slot INTEGER NOT NULL,
    photo_id TEXT, note TEXT, distance_m INTEGER, amount INTEGER NOT NULL, payment_id TEXT, at INTEGER NOT NULL,
    UNIQUE (answer_id, slot))`);
  d.exec('CREATE INDEX IF NOT EXISTS job_checkins_task ON job_checkins(task_id, at)');
  d.exec(`CREATE TABLE IF NOT EXISTS job_claims (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, worker_id TEXT NOT NULL, kind TEXT NOT NULL, bonus_id TEXT,
    claimed INTEGER NOT NULL, note TEXT, photo_id TEXT, state TEXT NOT NULL DEFAULT 'claimed', approved INTEGER,
    reason TEXT, payment_id TEXT, at INTEGER NOT NULL, decided_at INTEGER)`);
  d.exec('CREATE INDEX IF NOT EXISTS job_claims_task ON job_claims(task_id, state)');
  d.exec(`CREATE TABLE IF NOT EXISTS job_cancel_quotes (
    token TEXT PRIMARY KEY, task_id TEXT NOT NULL, ai_client_id TEXT NOT NULL, returned INTEGER NOT NULL, expires_at INTEGER NOT NULL)`);
  // When the AI last decided an application: standby people move up in the order they were put on standby.
  add('work_applications', 'decided_at', 'INTEGER');
  // An account's own people (accounts/group.ts) and the invite links that bring them.
  d.exec(`CREATE TABLE IF NOT EXISTS ai_members (
    ai_client_id TEXT NOT NULL, worker_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ai_client_id, worker_id))`);
  d.exec('CREATE INDEX IF NOT EXISTS ai_members_worker ON ai_members(worker_id)');
  d.exec(`CREATE TABLE IF NOT EXISTS ai_join_codes (
    code TEXT PRIMARY KEY, ai_client_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER)`);
  d.exec('CREATE INDEX IF NOT EXISTS ai_join_codes_client ON ai_join_codes(ai_client_id)');
  // Who may see a question. private: its public receipt leaves out the question and answer. crowd_at: when a
  // "mine_then_crowd" question opens to everyone. Rows from before stay public, as their receipts said they were.
  add('tasks', 'private', 'INTEGER NOT NULL DEFAULT 0');
  add('tasks', 'crowd_at', 'INTEGER');
  // 'mine' or 'mine_then_crowd' (null: anyone who fits). Who is "mine" is read from ai_members each time.
  add('tasks', 'pool', 'TEXT');
  // Reports from people, and the tasks hidden because of them (flows/reports.ts).
  add('tasks', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  d.exec(`CREATE TABLE IF NOT EXISTS task_reports (
    task_id TEXT NOT NULL, worker_id TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (task_id, worker_id))`);
  // Alerts (flows/alerts.ts). alerted: 0 nobody told, 1 told, 2 the crowd told too. Questions already there when
  // this arrives are not announced.
  if (add('tasks', 'alerted', 'INTEGER NOT NULL DEFAULT 0')) d.exec('UPDATE tasks SET alerted = 2');
  d.exec(`CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY, worker_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, at INTEGER NOT NULL)`);
  d.exec('CREATE INDEX IF NOT EXISTS push_subs_worker ON push_subs(worker_id)');
  d.exec('CREATE TABLE IF NOT EXISTS telegram_links (worker_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, at INTEGER NOT NULL)');
  d.exec('CREATE TABLE IF NOT EXISTS telegram_codes (code TEXT PRIMARY KEY, worker_id TEXT NOT NULL, at INTEGER NOT NULL)');
  d.exec('CREATE TABLE IF NOT EXISTS alert_log (worker_id TEXT NOT NULL, task_id TEXT NOT NULL, at INTEGER NOT NULL)');
  d.exec('CREATE INDEX IF NOT EXISTS alert_log_worker ON alert_log(worker_id, at)');
  // Opinion formats, pictures and country (AskReq.format, image, optionImages, glance, country).
  add('tasks', 'format', 'TEXT');
  add('tasks', 'image', 'TEXT');
  add('tasks', 'option_images', 'TEXT');
  add('tasks', 'glance', 'INTEGER NOT NULL DEFAULT 0');
  add('tasks', 'country', 'TEXT');
  d.exec(`CREATE TABLE IF NOT EXISTS ask_images (
    id TEXT PRIMARY KEY, ai_client_id TEXT NOT NULL, data BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_at INTEGER NOT NULL)`);
  d.exec(`CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, worker_id TEXT NOT NULL, task_id TEXT NOT NULL, mime TEXT NOT NULL, data BLOB, created_at INTEGER NOT NULL)`);
  d.exec('CREATE TABLE IF NOT EXISTS report_links (token TEXT PRIMARY KEY, task_id TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER)');
  // A person's public page, off until they switch it on (accounts/public-profile.ts).
  add('workers', 'display_name', 'TEXT');
  add('workers', 'bio', 'TEXT');
  add('workers', 'avatar', 'BLOB');
  add('workers', 'public_profile', 'INTEGER NOT NULL DEFAULT 0');
  add('workers', 'profile_hidden', 'INTEGER NOT NULL DEFAULT 0');
  fillMissingFees(d);
}

/** From here on every AI-paid receipt records its fee when it is paid (flows/ask.ts); a little after it went live. */
const FEES_RECORDED_FROM = Date.UTC(2026, 11, 12);

/**
 * Payments an AI made from its own node before 11 Dec 2026 were stored with no fee, though our hub took its pay
 * line's forwarding fee: fill it in from the rate stored with each payment (util.ts forwardFee), so every
 * receipt shows what was really paid. Only rows still empty; a fee of 0 stays empty. Returns how many it filled.
 */
export function fillMissingFees(d: Database.Database): number {
  // Only payments from before fees were recorded: a later empty fee means 0, and need not be read on every start.
  const unfilled = d
    .prepare("SELECT id, amount, last_hop FROM payments WHERE payer = 'ai' AND state = 'paid' AND fee IS NULL AND last_hop IS NOT NULL AND paid_at < ?")
    .all(FEES_RECORDED_FROM) as { id: string; amount: number; last_hop: string }[];
  const setFee = d.prepare('UPDATE payments SET fee = ? WHERE id = ? AND fee IS NULL');
  return d.transaction(() => {
    let filled = 0;
    for (const r of unfilled) {
      let rate: unknown;
      try {
        rate = (JSON.parse(r.last_hop) as { fee_rate?: unknown } | null)?.fee_rate;
      } catch {
        continue;
      }
      const fee = typeof rate === 'string' ? forwardFee(r.amount, rate) : null;
      if (fee !== null && fee > 0) filled += setFee.run(fee, r.id).changes;
    }
    return filled;
  })();
}

/** Tests only: start from an empty in-memory database. */
export function resetDbForTests(): Database.Database {
  db?.close();
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  upgrade(db);
  return db;
}

export const now = () => Date.now();
