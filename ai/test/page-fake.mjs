// A stand for looking at the "Be the AI" page WITHOUT real nodes. NOT a test of Fiber.
//
//   cd ai && node --experimental-strip-types test/page-fake.mjs
//   then, from app/:  ENGINE_URL=http://127.0.0.1:8463 NEXT_DIST_DIR=.next-ai npx next dev -p 3015
//   open http://localhost:3015/ai and use the judge code PAGE-DEMO
//
// Real: the engine (own process, port 8463, own database), /api/be-the-ai, the demo AI program,
// the "ask a human" client, the locking and unlocking of answers.
// Fake: the AI's wallet (ai/test/fakes.ts, no money moves) and the worker (a robot that answers
// after 3 seconds by writing the rows the accounts and money parts would write).
// For the same thing with real money use: test/e2e-native.mjs --page
//
// Stop it: create the file engine/data/ask-dev.stop, or wait 30 minutes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createAskHuman } from '../src/index.ts';
import { createService } from '../src/service/server.ts';
import { FakeNode, LAST_HOP, lockPayload } from './fakes.ts';

const engineDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine');
const ENGINE_PORT = 8463;
const SERVICE_PORT = 8474;
const ENGINE = `http://127.0.0.1:${ENGINE_PORT}`;
const DB_FILE = path.join(engineDir, 'data', 'ask-dev.sqlite');
const STOP_FILE = path.join(engineDir, 'data', 'ask-dev.stop');
const CKB = 100_000_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;

for (const f of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, STOP_FILE]) fs.rmSync(f, { force: true });
const env = { ...process.env, PORT: String(ENGINE_PORT), DB_PATH: './data/ask-dev.sqlite', TICKER: '0', DEMO_AI_URL: `http://127.0.0.1:${SERVICE_PORT}` };
const tsx = path.join(engineDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const made = spawnSync(process.execPath, [tsx, 'src/flows/ask.ts', 'new-client', 'Demo AI (page stand)', '--demo'], { cwd: engineDir, env, encoding: 'utf8' });
const apiKey = (made.stdout.match(/^blitz_[A-Za-z0-9_-]+$/m) ?? [])[0];
if (!apiKey) throw new Error(`could not make an API key: ${made.stderr.slice(0, 300)}`);
const log = fs.openSync(path.join(engineDir, 'data', 'ask-dev-engine.log'), 'w');
const engine = spawn(process.execPath, [tsx, 'src/index.ts'], { cwd: engineDir, env, stdio: ['ignore', log, log], windowsHide: true });
console.log(`engine PID ${engine.pid}`);

let service = null;
let node = null;
let db = null;
try {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { up = (await fetch(`${ENGINE}/api/health`)).ok; } catch { /* not up yet */ } if (!up) await sleep(500); }
  if (!up) throw new Error('the engine did not start; see engine/data/ask-dev-engine.log');
  node = await new FakeNode().start();
  const blitz = createAskHuman({ engineUrl: ENGINE, apiKey, nodeRpcUrl: node.url, limit: { maxPerPayment: 1 * CKB, maxPerWindow: 10 * CKB } });
  service = createService({ blitz, log: (l) => console.log(`[ai program] ${l}`) });
  await new Promise((r) => service.listen(SERVICE_PORT, '127.0.0.1', r));

  const Database = createRequire(path.join(engineDir, 'package.json'))('better-sqlite3');
  db = new Database(DB_FILE);
  db.pragma('busy_timeout = 5000');
  db.prepare('INSERT INTO judge_codes (code, label, budget, used, created_at) VALUES (?, ?, ?, 0, ?)').run('PAGE-DEMO', 'page stand', 5 * CKB, Date.now());
  const workers = [0, 1, 2].map(() => {
    const w = id('w');
    db.prepare(`INSERT INTO workers (id, pubkey, address, lock_script, device_id, session_hash, test_state, test_attempts, coins_state, channel_state, hub_connected, created_at)
                VALUES (?, ?, 'ckt1-robot', '{}', ?, ?, 'passed', 1, 'confirmed', 'ready', 1, ?)`).run(w, '02' + crypto.randomBytes(32).toString('hex'), id('d'), crypto.randomBytes(32).toString('hex'), Date.now());
    return w;
  });
  /** One robot person answers: the rows the accounts part (answer, payment) and the money part (offer) would write. */
  async function answer(task, workerId, value) {
    const answerId = id('a'), paymentId = id('p'), at = Date.now();
    db.prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, ?, 'passed', ?, ?, 3000)").run(answerId, task.id, workerId, JSON.stringify(value), at - 3000, at);
    db.prepare("INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at) VALUES (?, ?, ?, ?, 'ai', ?, 'awaiting_invoice', ?)").run(paymentId, answerId, workerId, task.id, task.price, at);
    const locked = await lockPayload({ taskId: task.id, answerId, type: task.answer_type, value });
    const inv = node.addInvoice({ amount: BigInt(task.price), secret: locked.secret });
    db.prepare("UPDATE payments SET state = 'invoiced', invoice = ?, payment_hash = ?, ciphertext = ?, iv = ?, last_hop = ?, invoiced_at = ? WHERE id = ?")
      .run(inv.invoice, inv.paymentHash, locked.ciphertext, locked.iv, JSON.stringify(LAST_HOP), Date.now(), paymentId);
  }
  // Three robots: for a 3-person question two agree and one does not, so the page shows "2 of 3 agreed".
  const say = (t, n) => (t.answer_type === 'yes_no' ? n !== 2 : t.answer_type === 'choice' ? (n === 2 ? 0 : 1) : n === 2 ? 5 : 4);
  console.log(`ready: engine ${ENGINE}, judge code PAGE-DEMO (5 CKB of FAKE money). Stop: create ${STOP_FILE}`);
  const seen = new Set();
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until && !fs.existsSync(STOP_FILE)) {
    for (const t of db.prepare("SELECT id, answer_type, price, workers_needed FROM tasks WHERE kind = 'ai' AND state = 'open'").all()) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      void (async () => {
        for (let n = 0; n < t.workers_needed; n++) { await sleep(n === 0 ? 3000 : 1200); await answer(t, workers[n], say(t, n)); }
        db.prepare("UPDATE tasks SET state = 'answered' WHERE id = ? AND state = 'open'").run(t.id);
        console.log(`robot answered ${t.id}`);
      })().catch((e) => console.log(`robot problem: ${e.message}`));
    }
    await sleep(300);
  }
} finally {
  fs.rmSync(STOP_FILE, { force: true });
  if (service) { service.closeAllConnections(); await new Promise((r) => service.close(r)); }
  if (node) await node.stop();
  if (db) db.close();
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(engine.pid), '/T', '/F'], { windowsHide: true });
  else engine.kill();
  console.log('stopped');
}
