// Crash test on the REAL stack: while a new person answers tasks and is paid, our engine is killed hard
// (like a power cut or a crash) several times and started again. Afterwards the books and the pay line must agree:
//   1. the money the worker's pay line actually received (the hub's own balance for that line) equals exactly what our
//      books say was paid since the start of the test, so nothing was paid twice and nothing was lost;
//   2. no answer was paid twice, and no payment hash was used twice;
//   3. nothing is left stuck in 'paying';
//   4. the number of payment.paid events equals the number of paid rows.
// Usage (from app/, with everything running): node tests/e2e/chaos-engine.mjs [kills=3] [baseUrl]
// Needs enough plain CKB in the funding wallet and the server wallet (see README, "plain CKB"): about 190 each.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const KILLS = Number(process.argv[2] ?? 3);
const BASE = process.argv[3] ?? 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const Database = require('better-sqlite3');
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'engine', '.env'), 'utf8').split(/\r?\n/)
  .filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const PORT = Number(env.PORT ?? 8460);
const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = () => new Database(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
let failures = 0;
const check = (ok, what, extra = {}) => { log(ok ? 'check.ok' : 'check.FAILED', { what, ...extra }); if (!ok) failures++; };

const hubCall = async (method, params) => {
  const res = await fetch(env.HUB_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params: [params] }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error).slice(0, 200)}`);
  return body.result;
};
const pub = (p) => '0x' + p.replace(/^0x/, '');
/** What the hub says the worker's pay line holds on the worker's side, in the pay coin's units. */
async function workerSide(w) {
  const { channels } = await hubCall('list_channels', { pubkey: pub(w.pubkey) });
  const ready = channels.filter((c) => c.channel_id === w.channel_id || /CHANNEL_READY|ChannelReady/i.test(JSON.stringify(c.state)));
  const mine = ready.find((c) => c.channel_id === w.channel_id) ?? ready[0];
  return mine ? BigInt(mine.remote_balance) : null;
}
const paidSum = (db, id) => BigInt(db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE worker_id = ? AND state = 'paid'").get(id).s);

function killEngine() {
  // Fastest way: the PID file our start script wrote (a hard kill, no goodbye). Falls back to the port owner.
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(repo, 'ops', 'nodes', 'run-engine.pid'), 'utf8'));
    process.kill(pid, 'SIGKILL');
    return `killed ${pid}`;
  } catch { /* fall through */ }
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$c=(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue).OwningProcess; if($c){Stop-Process -Id $c -Force; "killed $c"} else {"nothing on ${PORT}"}`], { encoding: 'utf8' });
  return r.stdout.trim();
}
function startEngine() {
  const t = Date.now();
  spawnSync(process.execPath, ['run-all.mjs'], { cwd: path.join(repo, 'ops'), encoding: 'utf8', timeout: 240_000 });
  return Math.round((Date.now() - t) / 100) / 10;
}

// 1. A new person, answering tasks (the normal worker driver).
const out = fs.openSync(path.join(here, 'results', 'chaos-worker.log'), 'a');
const worker = spawn(process.execPath, ['tests/e2e/worker-flow.mjs', BASE, '16'], { cwd: path.join(repo, 'app'), stdio: ['ignore', out, out] });
const exited = new Promise((r) => worker.once('exit', (code) => r(code)));
let w = null;
{
  const db = open();
  for (let i = 0; i < 1000 && !w; i++) {
    w = db.prepare("SELECT * FROM workers WHERE is_demo = 0 AND created_at > ? AND channel_state = 'ready' ORDER BY created_at DESC LIMIT 1").get(t0) ?? null;
    if (!w) await sleep(300);
  }
  db.close();
}
if (!w) { log('error', { message: 'no new worker got a ready pay line in 5 minutes' }); worker.kill(); process.exit(1); }
log('worker.ready', { id: w.id });

// 2. A new pay line starts at zero on the worker's side, so at the end its balance must equal everything we paid.
// 3. Kill the engine hard, several times, the first one inside the burst of payments that is released the moment the
//    pay line becomes ready, the others at uneven moments after each restart.
for (let k = 1; k <= KILLS; k++) {
  // Wait for a payment that is on its way right now ('paying': the hub was told, the books not yet settled).
  const dbk = open();
  let hit = false;
  for (let i = 0; i < 1200 && !hit; i++) {
    hit = dbk.prepare("SELECT COUNT(*) n FROM payments WHERE worker_id = ? AND state = 'paying'").get(w.id).n > 0;
    if (!hit) await sleep(25);
    if (!hit && i % 40 === 0 && (await Promise.race([exited, sleep(1)])) !== undefined) break;
  }
  if (!hit) { dbk.close(); log('note', { message: 'no payment was in flight for kill ' + k }); break; }
  const result = killEngine();
  const inFlight = dbk.prepare("SELECT state, COUNT(*) n FROM payments WHERE worker_id = ? GROUP BY state").all(w.id);
  dbk.close();
  log('engine.kill', { k, result, whileInFlight: true, books: inFlight });
  await sleep(2000);
  log('engine.restarted', { k, seconds: startEngine() });
}
const code = await exited;
log('worker.exit', { code });

// 4. Let anything in flight settle, then compare.
await sleep(20_000);
const db = open();
let stuck = 0;
for (let i = 0; i < 24; i++) {
  stuck = db.prepare("SELECT COUNT(*) n FROM payments WHERE worker_id = ? AND state IN ('paying', 'invoiced')").get(w.id).n;
  if (stuck === 0) break;
  await sleep(5000);
}
// Anything still unsettled inside the pay line itself (a payment the hub passed on but the line has not booked yet).
let tlcs = 1;
for (let i = 0; i < 24 && tlcs > 0; i++) {
  const { channels } = await hubCall('list_channels', { pubkey: pub(w.pubkey) });
  tlcs = (channels.find((c) => c.channel_id === w.channel_id)?.pending_tlcs ?? []).length;
  if (tlcs > 0) await sleep(5000);
}
const paid1 = paidSum(db, w.id);
const remote1 = await workerSide(w);
const dAfter = paidSum(db, w.id);
const lineNow = (await hubCall('list_channels', { pubkey: pub(w.pubkey) })).channels.find((c) => c.channel_id === w.channel_id);
check(lineNow && /CHANNEL_READY|ChannelReady/i.test(JSON.stringify(lineNow.state)), 'the pay line is still open (no forced close)', { state: lineNow?.state });
check(tlcs === 0, 'nothing is left in flight inside the pay line', { tlcs });
const byState = db.prepare('SELECT state, COUNT(*) n FROM payments WHERE worker_id = ? GROUP BY state').all(w.id);
log('final', { remote1: String(remote1), paid1: String(paid1), byState });
const remote0 = 0n; const paid0 = 0n; // a new line: the worker's side starts at zero
check(paid1 === dAfter, 'no payment landed while comparing');
check(remote1 !== null && remote0 !== null && remote1 - remote0 === paid1 - paid0, 'what the pay line received equals what our books say was paid', { lineGot: String(remote1 - remote0), booksSay: String(paid1 - paid0) });
const dupAnswer = db.prepare("SELECT answer_id, COUNT(*) n FROM payments WHERE worker_id = ? AND state = 'paid' GROUP BY answer_id HAVING n > 1").all(w.id);
check(dupAnswer.length === 0, 'no answer was paid twice', { dupAnswer });
const dupHash = db.prepare("SELECT payment_hash, COUNT(*) n FROM payments WHERE payment_hash IS NOT NULL GROUP BY payment_hash HAVING n > 1").all();
check(dupHash.length === 0, 'no payment hash was used twice', { dupHash: dupHash.length });
check(stuck === 0, 'nothing is left stuck in paying or invoiced', { stuck });
const evPaid = db.prepare("SELECT COUNT(*) n FROM events WHERE worker_id = ? AND type = 'payment.paid'").get(w.id).n;
const rowPaid = db.prepare("SELECT COUNT(*) n FROM payments WHERE worker_id = ? AND state = 'paid'").get(w.id).n;
check(evPaid === rowPaid, 'paid events equal paid rows', { evPaid, rowPaid });
check(rowPaid > 0, 'the worker was paid at all', { rowPaid });
db.close();
log('summary', { kills: KILLS, failures });
process.exit(failures ? 1 : 0);
