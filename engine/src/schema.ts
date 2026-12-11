// Database tables (SQLite). The database is the meeting point between the parts of the engine:
// one part writes a row, another part's ticker notices it. See docs/ARCHITECTURE.md.
// Amounts are shannons (INTEGER). Times are ms since 1970 (INTEGER). JSON is stored as TEXT.

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,                       -- 'w_' + random
  pubkey TEXT NOT NULL UNIQUE,               -- wallet id: Fiber node pubkey, 66 hex chars, no 0x, lowercase
  address TEXT NOT NULL,                     -- the wallet's CKB testnet address
  lock_script TEXT NOT NULL,                 -- JSON {code_hash, hash_type, args}
  device_id TEXT NOT NULL,                   -- from the httpOnly device cookie (one wallet per browser gets coins)
  ip_hash TEXT,
  session_hash TEXT NOT NULL,                -- sha256 hex of the bearer token
  is_demo INTEGER NOT NULL DEFAULT 0,        -- our own demo worker; labelled "demo" everywhere
  judge_code TEXT,                           -- set when registered through a judge link
  test_state TEXT NOT NULL DEFAULT 'none',   -- none | passed | failed
  test_attempts INTEGER NOT NULL DEFAULT 0,
  coins_state TEXT NOT NULL DEFAULT 'none',  -- none | sending | sent | confirmed | failed | denied
  coins_tx TEXT,
  coins_denied_reason TEXT,                  -- device | daily_cap
  coins_sent_at INTEGER,
  channel_state TEXT NOT NULL DEFAULT 'none',-- none | opening | ready | closing | closed | failed
  channel_id TEXT,
  channel_outpoint TEXT,
  channel_attempts INTEGER NOT NULL DEFAULT 0,
  channel_error TEXT,
  channel_opened_at INTEGER,
  channel_ready_at INTEGER,
  blocked INTEGER NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  golden_seen INTEGER NOT NULL DEFAULT 0,    -- hidden checks answered
  golden_correct INTEGER NOT NULL DEFAULT 0,
  hub_connected INTEGER NOT NULL DEFAULT 0,  -- from the last sync
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS workers_device ON workers(device_id);
CREATE INDEX IF NOT EXISTS workers_session ON workers(session_hash);

CREATE TABLE IF NOT EXISTS login_nonces (
  nonce TEXT PRIMARY KEY,
  pubkey TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,                       -- 't_' + random
  kind TEXT NOT NULL,                        -- platform | ai | golden | test
  question TEXT NOT NULL,
  context TEXT,
  answer_type TEXT NOT NULL,                 -- yes_no | choice | number
  options TEXT,                              -- JSON string[] for choice
  price INTEGER NOT NULL,                    -- per worker
  workers_needed INTEGER NOT NULL DEFAULT 1, -- 1, or 3 for majority
  ai_client_id TEXT,                         -- kind = ai
  ai_guess TEXT,                             -- JSON AnswerValue; never sent to workers
  max_price INTEGER,
  judge_code TEXT,                           -- "Be the AI" asks made with a judge code
  state TEXT NOT NULL DEFAULT 'open',        -- open | answered | settled | expired | cancelled | no_agreement
  result TEXT,                               -- JSON AnswerValue: the agreed answer
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS tasks_state ON tasks(state, kind);

-- Right answers live in their own table so a task row can be sent to a browser without leaking them.
CREATE TABLE IF NOT EXISTS known_answers (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  answer TEXT NOT NULL,                      -- JSON AnswerValue
  use TEXT NOT NULL                          -- test | hidden
);

CREATE TABLE IF NOT EXISTS answers (
  id TEXT PRIMARY KEY,                       -- 'a_' + random
  task_id TEXT NOT NULL REFERENCES tasks(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  value TEXT,                                -- JSON AnswerValue; NULL while only started
  check_state TEXT NOT NULL DEFAULT 'started', -- started | pending | passed | failed
  check_reason TEXT,
  started_at INTEGER NOT NULL,
  submitted_at INTEGER,
  duration_ms INTEGER,
  UNIQUE(task_id, worker_id)
);
CREATE INDEX IF NOT EXISTS answers_worker ON answers(worker_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,                       -- 'p_' + random
  answer_id TEXT NOT NULL UNIQUE REFERENCES answers(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  payer TEXT NOT NULL,                       -- 'server' | 'ai'
  amount INTEGER NOT NULL,
  fee INTEGER,
  state TEXT NOT NULL,                       -- awaiting_channel | awaiting_invoice | invoiced | paying | paid | failed
  invoice TEXT,
  payment_hash TEXT,
  ciphertext TEXT,
  iv TEXT,
  last_hop TEXT,                             -- JSON LastHop
  preimage TEXT,                             -- proof of payment, known once paid
  pay_started_at INTEGER,
  pay_ms INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  invoiced_at INTEGER,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS payments_worker ON payments(worker_id, state);
CREATE INDEX IF NOT EXISTS payments_hash ON payments(payment_hash);
CREATE INDEX IF NOT EXISTS payments_task ON payments(task_id);
CREATE INDEX IF NOT EXISTS payments_paid ON payments(state, paid_at); -- the public receipts list

-- Photos sent with photo-task answers (accounts/photos.ts). data is set to NULL when the photo is deleted
-- (PHOTO_RULES.keepDays after it was paid, or when it can no longer be paid); the two fingerprints stay, so
-- the same photo cannot be sent again. EXIF and other hidden data are removed before data is stored.
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,                       -- 'ph_' + random
  worker_id TEXT NOT NULL REFERENCES workers(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  answer_id TEXT,                            -- set when an answer uses it
  sha256 TEXT NOT NULL,                      -- of the stored bytes, 64 hex, no 0x
  dhash TEXT NOT NULL,                       -- 64-bit "looks the same" fingerprint, 16 hex
  bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  data BLOB,                                 -- the JPEG; NULL once deleted
  taken_at INTEGER,                          -- the file's own time, as the page sent it (a weak check)
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  delete_reason TEXT
);
CREATE INDEX IF NOT EXISTS photos_sha ON photos(sha256);
CREATE INDEX IF NOT EXISTS photos_task ON photos(task_id, worker_id);
CREATE INDEX IF NOT EXISTS photos_kept ON photos(deleted_at);

-- What happened to an AI key's questions, in order (flows/events-feed.ts). Read with GET /api/events, and sent to
-- the key's webhook when it has one. Thin on purpose: the AI fetches the details with its key.
CREATE TABLE IF NOT EXISTS ai_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ai_client_id TEXT NOT NULL,
  type TEXT NOT NULL,                        -- question.answered | question.settled | question.expired | ... | ping
  task_id TEXT,
  state TEXT,
  at INTEGER NOT NULL,
  -- Webhook delivery: 'none' (no webhook when it happened), 'pending', 'delivered', 'failed' (gave up).
  delivery TEXT NOT NULL DEFAULT 'none',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS ai_events_client ON ai_events(ai_client_id, id);
CREATE INDEX IF NOT EXISTS ai_events_due ON ai_events(next_try_at) WHERE delivery = 'pending';

CREATE TABLE IF NOT EXISTS ai_clients (
  id TEXT PRIMARY KEY,                       -- 'ai_' + random
  name TEXT NOT NULL,
  api_key_hash TEXT NOT NULL UNIQUE,         -- sha256 hex of the api key
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Site visits for the sign-up funnel (judge/funnel.ts): counts per day and source only. No address, no id,
-- nothing about the visitor. The page sends one visit per browser per day.
CREATE TABLE IF NOT EXISTS visits (
  day TEXT NOT NULL,                         -- YYYY-MM-DD (UTC)
  source TEXT NOT NULL,                      -- invite | direct
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source)
);

-- Prepaid AI keys (flows/prepaid.ts): the balance is the sum of these moves, in their coin's smallest unit.
CREATE TABLE IF NOT EXISTS prepaid_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ai_client_id TEXT NOT NULL REFERENCES ai_clients(id),
  kind TEXT NOT NULL,                        -- topup | grant | spend
  amount INTEGER NOT NULL,                   -- always positive; 'spend' takes away
  coin TEXT NOT NULL,
  task_id TEXT,
  payment_id TEXT UNIQUE,                    -- a payment is charged once
  topup_id TEXT UNIQUE,                      -- a top-up is credited once
  note TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS prepaid_moves_client ON prepaid_moves(ai_client_id, coin);
CREATE INDEX IF NOT EXISTS prepaid_moves_task ON prepaid_moves(task_id);

CREATE TABLE IF NOT EXISTS prepaid_topups (
  id TEXT PRIMARY KEY,                       -- 'tu_' + random
  ai_client_id TEXT NOT NULL REFERENCES ai_clients(id),
  amount INTEGER NOT NULL,
  coin TEXT NOT NULL,
  state TEXT NOT NULL,                       -- open | paid | expired
  invoice TEXT NOT NULL,
  payment_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE TABLE IF NOT EXISTS judge_codes (
  code TEXT PRIMARY KEY,
  label TEXT,
  budget INTEGER NOT NULL,                   -- shannons reserved for this judge
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Feed for the Inside view and for debugging. Never put secrets here.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,                        -- e.g. worker.registered, test.passed, coins.sent, payline.ready, answer.passed, payment.paid
  worker_id TEXT,
  task_id TEXT,
  payment_id TEXT,
  data TEXT                                  -- JSON
);
CREATE INDEX IF NOT EXISTS events_at ON events(at);

-- Money our safety watcher collected from a person's force-closed pay line, sent back to them (flows/refund.ts).
-- One row per collecting transaction, ever: its hash is the key, so the same money can never be owed twice.
CREATE TABLE IF NOT EXISTS refunds (
  settle_tx TEXT PRIMARY KEY,                -- the transaction in which the watcher collected the money
  worker_id TEXT NOT NULL REFERENCES workers(id),
  channel_outpoint TEXT NOT NULL,            -- the pay line it came from
  ckb_shannons INTEGER NOT NULL,             -- what the watcher's wallet gained, read from the chain
  udt TEXT,                                  -- JSON token script, or NULL when only CKB came in
  units TEXT NOT NULL DEFAULT '0',           -- token units gained (a big number, so text)
  state TEXT NOT NULL DEFAULT 'due',         -- due | sending | sent | confirmed | failed
  refund_tx TEXT,                            -- our transaction that pays it back
  signed_tx TEXT,                            -- its signed bytes, kept so a lost one is sent again byte for byte
  sends INTEGER NOT NULL DEFAULT 0,          -- transactions built for it (a lost one that can never commit is rebuilt)
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS refunds_worker ON refunds(worker_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,                      -- paused ('1'|'0'), ...
  value TEXT NOT NULL
);
`;
