// Full worker flow on the REAL stack: real screens (next start), real engine (ticker on), real Fiber nodes,
// real browser wallet, practice money. Answers the test task and hidden checks correctly by reading the
// known answers from the engine's database (a test-only shortcut: a real worker just knows them).
// Usage (from app/): node tests/e2e/worker-flow.mjs [baseUrl] [paidTasks]
// E2E_BROWSER=webkit runs it in Safari's engine; E2E_DEVICE="iPhone 15" (any Playwright device name) gives that
// phone's screen, touch and user agent. Default: Chromium on a desktop window.
// Writes JSON lines and screenshots to tests/e2e/results/ (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, devices } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results'); fs.mkdirSync(out, { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
const WANT_PAID = Number(process.argv[3] ?? 5);
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const t0 = Date.now();
const since = () => Math.round((Date.now() - t0) / 100) / 10;
const log = (event, data = {}) => { const l = JSON.stringify({ s: since(), event, ...data }); fs.appendFileSync(path.join(out, 'worker-flow.jsonl'), l + '\n'); console.log(l); };
const shot = async (page, name) => page.screenshot({ path: path.join(out, `${String(Math.round(since())).padStart(4, '0')}-${name}.png`), fullPage: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every question we might see, with its right answer when we know one.
// Read again on a miss: an AI can ask new questions while the run is going.
let rows = [];
const key = (r) => r.question.length + (r.context ?? '').length;
const loadRows = () => {
  rows = db.prepare(`SELECT t.question, t.context, t.answer_type, t.options, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id`).all();
  // Many tasks share a question and differ only in their context text, so match both.
  rows.sort((a, b) => key(b) - key(a));
};
loadRows();
const find = (text) => rows.find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
const lookup = (text) => find(text) ?? (loadRows(), find(text));

async function answerShown(page) {
  const card = page.locator('article').first();
  const text = await card.innerText();
  const row = lookup(text);
  if (!row) throw new Error('question not found in the database: ' + text.slice(0, 120));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^Yes/ : /^No/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else {
    for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
  }
  return { question: row.question.slice(0, 60), type: row.answer_type, known };
}

if (process.env.E2E_BROWSER && !['webkit', 'chromium'].includes(process.env.E2E_BROWSER)) throw new Error(`E2E_BROWSER must be webkit or chromium, not ${process.env.E2E_BROWSER}`);
const ENGINE = process.env.E2E_BROWSER === 'webkit' ? webkit : chromium;
const DEVICE = process.env.E2E_DEVICE ? devices[process.env.E2E_DEVICE] : null;
if (process.env.E2E_DEVICE && !DEVICE) throw new Error(`No Playwright device called ${process.env.E2E_DEVICE}`);
const ctx = await ENGINE.launchPersistentContext(path.join(out, 'profile-' + Date.now()), { headless: true, ...(DEVICE ?? { viewport: { width: 1280, height: 800 } }) });
log('browser', { engine: process.env.E2E_BROWSER ?? 'chromium', device: process.env.E2E_DEVICE ?? 'desktop' });
const page = ctx.pages()[0] ?? await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') log('console.error', { text: m.text().slice(0, 300) }); });
// E2E_WALLET_LOG=<file> keeps every console line from the page and from the wallet's own workers, with the time.
if (process.env.E2E_WALLET_LOG) {
  const walletLog = fs.createWriteStream(process.env.E2E_WALLET_LOG);
  const keep = (from) => (m) => walletLog.write(`${new Date().toISOString()} ${from} ${m.type()} ${m.text().slice(0, 2000).replace(/\n/g, ' | ')}\n`);
  page.on('console', keep('page'));
  page.on('worker', (w) => { walletLog.write(`${new Date().toISOString()} worker-start ${w.url().slice(0, 120)}\n`); w.on('console', keep('worker')); w.on('close', () => walletLog.write(`${new Date().toISOString()} worker-closed ${w.url().slice(0, 120)}\n`)); });
  page.on('crash', () => walletLog.write(`${new Date().toISOString()} PAGE CRASHED\n`));
}
try {
  await page.goto(BASE + '/');
  await shot(page, 'landing');
  await page.getByRole('link', { name: /Start earning/ }).first().click();
  // Start: wallet created, signed in, then the test.
  await page.waitForURL(/\/test/, { timeout: 180_000 });
  log('wallet.ready_and_on_test');
  await shot(page, 'test-intro');
  const begin = page.getByRole('button', { name: /start the test|begin|start/i }).first();
  if (await begin.isVisible().catch(() => false)) await begin.click();
  for (let i = 0; i < 3; i++) {
    await page.locator('article').first().waitFor();
    log('test.question', await answerShown(page));
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await page.getByText(/right/).first().waitFor({ timeout: 30_000 });
  await shot(page, 'test-result');
  log('test.result', { text: (await page.locator('main').innerText()).slice(0, 200) });
  await page.goto(BASE + '/tasks');

  let paid = 0; let answered = 0;
  const deadline = Date.now() + 15 * 60_000;
  while (paid < WANT_PAID && Date.now() < deadline) {
    const main = await page.locator('main').innerText();
    const firstTask = page.locator('main ul li button').first();
    if (await firstTask.isVisible().catch(() => false) && answered < WANT_PAID + 20) {
      await firstTask.click();
      await page.locator('article').first().waitFor({ timeout: 20_000 });
      const a = await answerShown(page);
      await readLikeAPerson(page);
      await page.getByRole('button', { name: /Send answer/ }).click();
      answered++;
      await page.getByText(/Paid in|waiting for your pay line|Passed|not right|other people/i).first().waitFor({ timeout: 30_000 }).catch(() => {});
      const seen = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      log('task.answered', { ...a, res: seen.slice(0, 220) });
      // The whole screen, not the first lines: a notice above the result can fill those.
      if (/Paid in/.test(seen)) { paid++; await shot(page, `paid-${paid}`); }
      const nxt = page.getByRole('button', { name: /Next task/ }).or(page.getByRole('link', { name: /Next task|Back to tasks/ })).first();
      if (await nxt.isVisible().catch(() => false)) await nxt.click(); else await page.goto(BASE + '/tasks');
    } else {
      log('waiting', { text: main.replace(/\s+/g, ' ').slice(0, 200) });
      await sleep(5000);
    }
    const w = db.prepare(`SELECT coins_state, channel_state, channel_error FROM workers ORDER BY created_at DESC LIMIT 1`).get();
    const p = db.prepare(`SELECT state, count(*) n, min(pay_ms) mn, max(pay_ms) mx FROM payments GROUP BY state`).all();
    log('engine', { worker: w, payments: p });
    // Queued pay lands without a 'Paid in' screen, so count what the engine actually paid this worker.
    paid = Math.max(paid, db.prepare(`SELECT count(*) n FROM payments WHERE state = 'paid' AND worker_id = (SELECT id FROM workers ORDER BY created_at DESC LIMIT 1)`).get().n);
  }
  // Leave politely: a wallet that vanishes while a payment is on its way makes Fiber close the pay line by force
  // after 30 s. Stay until nothing for this person is in flight (up to E2E_DRAIN_S seconds, 45 by default), and
  // say how fast the pay that waited for the pay line comes in.
  const drainS = Number(process.env.E2E_DRAIN_S ?? 45);
  const mine = (states) => db.prepare(`SELECT COUNT(*) n FROM payments WHERE state IN (${states.map(() => '?').join(', ')}) AND worker_id = (SELECT id FROM workers ORDER BY created_at DESC LIMIT 1)`).get(...states).n;
  for (let i = 0; i < drainS; i++) {
    const open = mine(['paying', 'invoiced', 'awaiting_invoice', 'awaiting_channel']);
    if (i % 5 === 0) log('drain', { paid: mine(['paid']), open });
    if (open === 0) break;
    await sleep(1000);
  }
  await page.goto(BASE + '/earnings'); await sleep(3000); await shot(page, 'earnings');
  // This person's payments only (all of them made this run).
  const pays = db.prepare(`SELECT pay_ms, amount, fee, state FROM payments WHERE worker_id = (SELECT id FROM workers ORDER BY created_at DESC LIMIT 1) ORDER BY created_at`).all();
  log('done', { paidOnScreen: paid, answered, paid: pays.filter((p) => p.state === 'paid').length, notPaid: pays.filter((p) => p.state !== 'paid').map((p) => p.state), payMs: pays.map((p) => p.pay_ms).filter((x) => x !== null) });
} catch (e) {
  log('error', { message: String(e.message).slice(0, 500) });
  await shot(page, 'error').catch(() => {});
} finally {
  await ctx.close();
}
