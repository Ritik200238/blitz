// A forced close from start to finish, for real on testnet (takes about 4.5 hours, in two runs):
//   start   a new person is paid, saves a backup, restores it in a second browser and presses
//           "That browser is gone: send the money here" (our server closes the old line by force).
//   finish  after the safety watcher has collected the person's share (about 4 hours later), the engine must send it
//           back to the person's address, and a new pay line must open while their page is open.
// Usage (from app/, with engine and website running): node tests/e2e/forced-close.mjs start|finish [baseUrl]
// Between the two, nothing needs to run. State is kept in tests/e2e/results/ (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results'); fs.mkdirSync(out, { recursive: true });
const PHASE = process.argv[2];
const BASE = process.argv[3] ?? 'http://localhost:3000';
const STATE = path.join(out, 'forced-close-state.json');
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'engine', '.env'), 'utf8').split(/\r?\n/)
  .filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const ENGINE = env.ENGINE_URL ?? `http://127.0.0.1:${env.PORT ?? 8460}`;

const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data }));
const check = (ok, what) => { log(ok ? 'check.ok' : 'check.FAILED', { what }); if (!ok) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, seconds) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(2000)) { const v = await fn(); if (v) return v; }
  return null;
};
const workerRow = (id) => db.prepare('SELECT * FROM workers WHERE id = ?').get(id);
const chain = async (method, params) => (await (await fetch(env.CKB_RPC_URL, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
})).json()).result;
const units = (d) => (d && d.length >= 34 ? BigInt('0x' + Buffer.from(d.slice(2, 34), 'hex').reverse().toString('hex')) : 0n);
async function holds(lock) {
  const cells = (await chain('get_cells', [{ script: lock, script_type: 'lock' }, 'asc', '0x64', null])).objects;
  return { ckb: cells.reduce((s, c) => s + Number(BigInt(c.output.capacity)), 0) / 1e8, points: Number(cells.reduce((s, c) => s + (c.output.type ? units(c.output_data) : 0n), 0n)) };
}

const questions = () => db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id').all()
  .sort((a, b) => (b.question + (b.context ?? '')).length - (a.question + (a.context ?? '')).length);
async function answerShown(page) {
  const card = page.locator('article').first();
  await card.waitFor({ timeout: 30_000 });
  const text = await card.innerText();
  const row = questions().find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  if (!row) throw new Error('question not found: ' + text.slice(0, 120));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^(Yes|Approve)/ : /^(No\b|Don.t)/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}
const browser = async (dir) => {
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 390, height: 844 }, acceptDownloads: true });
  return { ctx, page: ctx.pages()[0] ?? (await ctx.newPage()) };
};

let open;
try {
  if (PHASE === 'start') {
    const res = await fetch(`${ENGINE}/api/admin/judge-codes`, {
      method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'forced-close test', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }),
    });
    const { link } = await res.json();
    open = await browser(path.join(out, `profile-forced-a-${t0}`));
    let page = open.page;
    await page.goto(BASE + link);
    await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
    await page.waitForURL(/\/test/, { timeout: 180_000 });
    const me = db.prepare('SELECT * FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get().id;
    await page.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30_000 });
    for (let i = 0; i < 3; i++) {
      await sleep(4000);
      await answerShown(page);
      await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
    }
    await page.getByRole('button', { name: 'Go to the tasks' }).click({ timeout: 60_000 });
    await page.locator('main ul li button').first().click({ timeout: 30_000 });
    await answerShown(page);
    await page.getByRole('button', { name: /Send answer/ }).click();
    check(!!(await until(() => db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state = 'paid'").get(me), 330)), 'the new person was paid');
    await until(() => !db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state IN ('awaiting_invoice', 'invoiced', 'paying')").get(me), 90);
    await sleep(3000);
    await page.goto(BASE + '/earnings');
    const backup = path.join(out, `forced-backup-${t0}.json`);
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Save backup file' }).click()]);
    await download.saveAs(backup);
    const lock = JSON.parse(workerRow(me).lock_script);
    const before = await holds(lock);
    await open.ctx.close();

    const profileB = path.join(out, `profile-forced-b-${t0}`);
    open = await browser(profileB);
    page = open.page;
    await page.goto(BASE + '/restore');
    await page.locator('input[type=file]').setInputFiles(backup);
    await page.waitForURL(/\/(tasks|test)/, { timeout: 60_000 });
    fs.rmSync(backup); // it holds the test wallet's keys
    await page.goto(BASE + '/tasks');
    await page.getByText('Your old pay line stayed in the other browser').waitFor({ timeout: 150_000 });
    await page.getByRole('button', { name: 'That browser is gone: send the money here' }).click();
    const closing = await until(() => ['closing', 'closed'].includes(workerRow(me).channel_state) && workerRow(me), 240);
    check(!!closing, 'our server closed the old pay line');
    await sleep(5000);
    await page.goto(BASE + '/earnings');
    await page.getByText('Your pay line was closed by force').first().waitFor({ timeout: 60_000 }).catch(() => {});
    await page.screenshot({ path: path.join(out, 'forced-waiting.png'), fullPage: true });
    const shown = await page.locator('main').innerText();
    check(/collects it in about 4 hours/.test(shown) || /closed by force/.test(shown), 'the screen says the money comes back in about 4 hours');
    const outpoint = workerRow(me).channel_outpoint;
    const closeTx = (await (await fetch(env.HUB_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'list_channels', params: [{ include_closed: true }] }) })).json())
      .result.channels.find((c) => c.channel_outpoint === outpoint)?.shutdown_transaction_hash ?? null;
    fs.writeFileSync(STATE, JSON.stringify({ me, profileB, lock, before, outpoint, closeTx, closedAt: Date.now() }, null, 1));
    log('started', { me, closeTx, before, note: 'run "finish" after the watcher has collected (about 4 hours)' });
  } else if (PHASE === 'finish') {
    const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    log('waited', { hours: Math.round((Date.now() - st.closedAt) / 360e3) / 10 });
    open = await browser(st.profileB);
    const page = open.page;
    await page.goto(BASE + '/tasks');
    const refunded = await until(() => db.prepare("SELECT * FROM refunds WHERE worker_id = ? AND channel_outpoint = ? AND state = 'confirmed'").get(st.me, st.outpoint), 420);
    check(!!refunded, 'the engine sent the money back, and it is in a block');
    if (refunded) log('refund', { ckb: refunded.ckb_shannons / 1e8, points: refunded.units, tx: refunded.refund_tx });
    const after = await holds(st.lock);
    log('address', { before: st.before, after });
    check(after.ckb >= st.before.ckb + 180, 'the person\'s own address got the CKB back');
    if (refunded) check(after.points >= st.before.points + Number(refunded.units), 'the person\'s own address got the points back');
    const ready = await until(() => workerRow(st.me).channel_state === 'ready' && workerRow(st.me).channel_outpoint !== st.outpoint, 420);
    check(!!ready, 'a new pay line opened by itself while the page was open');
    await page.goto(BASE + '/earnings');
    await page.screenshot({ path: path.join(out, 'forced-finished.png'), fullPage: true });
  } else {
    console.log('usage: node tests/e2e/forced-close.mjs start|finish [baseUrl]');
    process.exitCode = 2;
  }
} catch (e) {
  check(false, 'the run finished: ' + String(e.message).slice(0, 400));
} finally {
  await open?.ctx.close().catch(() => {});
}
