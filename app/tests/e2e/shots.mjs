// Takes a picture of every worker screen for a design review: a new person walks the real path.
// Usage (from app/, engine + site running): node tests/e2e/shots.mjs <outDir> [desktop|phone]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const OUT = process.argv[2]; fs.mkdirSync(OUT, { recursive: true });
const phone = process.argv[3] === 'phone';
const BASE = 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'engine', '.env'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const ENGINE = env.ENGINE_URL ?? `http://127.0.0.1:${env.PORT ?? 8460}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, s) => { for (const end = Date.now() + s * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; } return null; };
const tag = phone ? 'm' : 'd';

const res = await fetch(`${ENGINE}/api/admin/judge-codes`, { method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'shots', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }) });
const link = (await res.json()).link;
const profile = path.join(OUT, `profile-${Date.now()}`);
const ctx = await chromium.launchPersistentContext(profile, { headless: true, viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone });
const page = ctx.pages()[0] ?? (await ctx.newPage());
const snap = async (name) => { await sleep(700); await page.screenshot({ path: path.join(OUT, `${name}-${tag}.png`), fullPage: true }); console.log('shot', name); };
try {
  await page.goto(BASE + link);
  await snap('01-judge-link');
  await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30000 });
  await page.waitForURL(/\/test|\/start/, { timeout: 180000 });
  await sleep(1500); await snap('02-start-or-setup');
  await page.waitForURL(/\/test/, { timeout: 180000 });
  await snap('03-test-intro');
  await page.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30000 });
  for (let i = 0; i < 3; i++) {
    await sleep(3000);
    const card = page.locator('article').first(); await card.waitFor({ timeout: 30000 });
    if (i === 0) await snap('04-test-question');
    const text = await card.innerText();
    const row = db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id').all().sort((a, b) => (b.question + (b.context ?? '')).length - (a.question + (a.context ?? '')).length).find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
    const known = row.answer == null ? null : JSON.parse(row.answer);
    if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^(Yes|Approve)/ : /^(No\b|Don.t)/ }).click();
    else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
    else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
    if (i === 0) await snap('05-test-answered');
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await snap('06-test-passed');
  await page.getByRole('button', { name: 'Go to the tasks' }).click({ timeout: 60000 });
  await sleep(2500); await snap('07-tasks');
  await page.locator('main ul li button').first().click({ timeout: 30000 });
  await sleep(1500); await snap('08-task-open');
  const me = db.prepare('SELECT id FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get().id;
  const card = page.locator('article').first(); const text = await card.innerText();
  const row = db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id').all().sort((a, b) => (b.question + (b.context ?? '')).length - (a.question + (a.context ?? '')).length).find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^(Yes|Approve)/ : /^(No\b|Don.t)/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
  await snap('09-task-answered');
  await page.getByRole('button', { name: /Send answer/ }).click();
  await sleep(1200); await snap('10-sent');
  const paid = await until(() => db.prepare("SELECT id FROM payments WHERE worker_id = ? AND state = 'paid' LIMIT 1").get(me), 420);
  await sleep(1500); await snap('11-paid');
  await page.goto(`${BASE}/earnings`); await sleep(3000); await snap('12-earnings');
  if (paid) { await page.goto(`${BASE}/receipt/${paid.id}`); await sleep(2500); await snap('13-receipt'); }
  await page.goto(`${BASE}/receipts`); await sleep(2500); await snap('14-receipts');
} catch (e) { console.log('FAILED', String(e.message).slice(0, 300)); await page.screenshot({ path: path.join(OUT, `fail-${tag}.png`), fullPage: true }).catch(() => {}); }
await ctx.close().catch(() => {});
fs.rmSync(profile, { recursive: true, force: true });
