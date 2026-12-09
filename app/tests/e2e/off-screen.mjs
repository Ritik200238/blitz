// "No payment starts while the page is off screen", tried for real on testnet: a new person is paid as usual, then
// their page goes off screen (as when a phone locks) right as they send an answer. That pay must wait, and must be
// paid as soon as the page is back. Fiber closes a pay line by force when a wallet stops answering mid-payment.
// The page's own "off screen" is faked in the browser (a headless browser is always on screen).
// Usage (from app/, with engine and website running): node tests/e2e/off-screen.mjs [baseUrl]
// Takes about 4 minutes. Writes screenshots to tests/e2e/results/ (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results'); fs.mkdirSync(out, { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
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
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; }
  return null;
};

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

/** Make the page believe it is (not) on screen, the way a phone tells it, and fire the event pages listen to. */
const setOnScreen = (page, on) => page.evaluate((v) => {
  window.__blitzVisibility = v ? 'visible' : 'hidden';
  if (!window.__blitzVisibilityPatched) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__blitzVisibility });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__blitzVisibility !== 'visible' });
    window.__blitzVisibilityPatched = true;
  }
  document.dispatchEvent(new Event('visibilitychange'));
}, on);

const newest = () => db.prepare('SELECT * FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get();
const pays = (me) => db.prepare('SELECT id, state FROM payments WHERE worker_id = ? ORDER BY created_at').all(me);

let ctx;
try {
  const res = await fetch(`${ENGINE}/api/admin/judge-codes`, {
    method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'off-screen test', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }),
  });
  const { link } = await res.json();
  ctx = await chromium.launchPersistentContext(path.join(out, `profile-offscreen-${t0}`), { headless: true, viewport: { width: 390, height: 844 } });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(BASE + link);
  await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await page.waitForURL(/\/test/, { timeout: 180_000 });
  const me = newest().id;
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
  const first = await until(() => db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state = 'paid'").get(me), 330);
  check(!!first, 'paid as usual while on screen');
  await until(() => !db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state IN ('awaiting_invoice', 'invoiced', 'paying')").get(me), 60);

  // The next task, sent just as the page leaves the screen.
  await page.getByRole('button', { name: 'Next task' }).click({ timeout: 45_000 }); // back to the list
  await page.locator('main ul li button').first().click({ timeout: 30_000 });
  await answerShown(page);
  await setOnScreen(page, false);
  await sleep(2500); // at least one sync that says "off screen"
  await page.getByRole('button', { name: /Send answer/ }).click();
  const paidBefore = pays(me).filter((p) => p.state === 'paid').length;
  await sleep(20_000);
  const held = pays(me);
  log('while_off_screen', { states: held.map((p) => p.state) });
  check(held.filter((p) => p.state === 'paid').length === paidBefore, 'nothing was paid while the page was off screen');
  check(held.some((p) => ['awaiting_invoice', 'invoiced'].includes(p.state)), 'the new pay is waiting');
  await page.screenshot({ path: path.join(out, 'off-screen-waiting.png'), fullPage: true });

  const backAt = Date.now();
  await setOnScreen(page, true);
  const paidAfter = await until(() => pays(me).filter((p) => p.state === 'paid').length > paidBefore, 60);
  log('back_on_screen', { secondsToPaid: Math.round((Date.now() - backAt) / 100) / 10 });
  check(!!paidAfter, 'paid once the page was back on screen');
  const w = db.prepare('SELECT channel_state FROM workers WHERE id = ?').get(me);
  check(w.channel_state === 'ready', 'the pay line is still open (no forced close)');
  await page.screenshot({ path: path.join(out, 'off-screen-paid.png'), fullPage: true });
  await until(() => !db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state IN ('awaiting_invoice', 'invoiced', 'paying')").get(me), 60);
} catch (e) {
  check(false, 'the run finished: ' + String(e.message).slice(0, 400));
} finally {
  await ctx?.close().catch(() => {});
}
