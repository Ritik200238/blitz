// The PRD items that unit tests alone cannot prove, on the REAL stack: real screens, engine and Fiber nodes.
//   1. A judge's setup runs during the test; time from opening the link to the first payment.
//   2. Ten good answers open the better-paid tasks.
//   3. Pay if screened out: a task closes while the person is on it.
//   4. Pay when the AI goes quiet: an AI asks, gets its answer, and never pays (takes about 6 minutes).
//   5. Back up, restore in a second browser, and see the ways back for the old pay line's money.
// Usage (from app/, with everything running): node tests/e2e/prd-rest.mjs [baseUrl]
// Writes screenshots to tests/e2e/results/ (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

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
const flat = (s) => s.replace(/\s+/g, ' ');

async function admin(pathname, body) {
  const res = await fetch(`${ENGINE}/api/admin${pathname}`, {
    method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`admin ${pathname}: ${res.status} ${await res.text()}`);
  return res.json();
}

// ---- answering ----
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

const errors = [];
async function browser(name) {
  const ctx = await chromium.launchPersistentContext(path.join(out, `profile-prd-${name}-${Date.now()}`), { headless: true, viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text().slice(0, 200)}`); });
  return { ctx, page };
}
const newest = () => db.prepare('SELECT * FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get();
const workerRow = (id) => db.prepare('SELECT * FROM workers WHERE id = ?').get(id);
const rows = (page) => page.locator('main ul li button');

const first = await browser('first');
let second;
try {
  const page = first.page;
  // ---- 1. judge: setup during the test, and time to first payment ----
  const { link } = await admin('/judge-codes', { label: 'prd-rest test', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 });
  const opened = Date.now();
  await page.goto(BASE + link);
  await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await page.waitForURL(/\/test/, { timeout: 180_000 });
  const me = newest().id;
  const sentDuringTest = await until(() => workerRow(me).coins_state !== 'none', 15);
  check(sentDuringTest && workerRow(me).test_state === 'none', 'the judge’s setup started before the test was taken');
  await page.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30_000 });
  for (let i = 0; i < 3; i++) {
    await sleep(8000); // a person reads before tapping
    await answerShown(page);
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  // In-app links only, as a person taps them: reloading the page while the pay line opens aborts the opening.
  await page.getByRole('button', { name: 'Go to the tasks' }).click({ timeout: 60_000 });
  await rows(page).first().click({ timeout: 30_000 });
  await answerShown(page);
  await readLikeAPerson(page);
  await page.getByRole('button', { name: /Send answer/ }).click();
  const paid = await until(() => db.prepare("SELECT paid_at FROM payments WHERE worker_id = ? AND state = 'paid' ORDER BY paid_at LIMIT 1").get(me), 400);
  check(!!paid, 'the judge was paid');
  const seconds = paid ? Math.round((paid.paid_at - opened) / 1000) : null;
  log('first_payment', { secondsFromOpeningTheLink: seconds, targetSeconds: 120 });

  // ---- 2. ten good answers open better-paid tasks ----
  const nextTask = () => page.getByRole('button', { name: 'Next task' }).click({ timeout: 45_000 });
  await nextTask();
  await rows(page).first().waitFor({ timeout: 30_000 });
  check(/better-paid tasks? (is|are) locked/.test(flat(await page.locator('main').innerText())), 'a new person is told better-paid tasks are locked');
  const passed = () => db.prepare("SELECT COUNT(*) AS n FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.worker_id = ? AND a.check_state = 'passed' AND t.kind != 'test'").get(me).n;
  for (let i = 0; i < 20 && passed() < 10; i++) {
    await rows(page).first().click({ timeout: 30_000 });
    await answerShown(page);
    await readLikeAPerson(page);
    await page.getByRole('button', { name: /Send answer/ }).click();
    await nextTask();
  }
  const earned = await until(async () => /Trusted: pays 2×/.test(await page.locator('main').innerText()), 20);
  check(passed() >= 10 && !!earned, 'after 10 good answers the better-paid tasks are on the list');
  await page.screenshot({ path: path.join(out, 'prd-levels.png') });

  // ---- 3. pay if screened out ----
  const question = `Does this greeting sound warm to you? (check ${Date.now() % 100000})`;
  const fee = { cwbtc: 100, rusd: 1_000_000, ckb: 10_000_000 }[env.PAY_COIN];
  const price = { cwbtc: 300, rusd: 3_000_000, ckb: 30_000_000 }[env.PAY_COIN];
  const added = await admin('/tasks', { kind: 'platform', question, context: 'Good to see you!', answerType: 'yes_no', price, workersNeeded: 1 });
  await rows(page).filter({ hasText: question }).click({ timeout: 40_000 });
  await page.locator('article').first().waitFor();
  await admin(`/tasks/${added.task.id}/cancel`);
  await page.locator('article').getByRole('button', { name: /^Yes/ }).click();
  await readLikeAPerson(page);
  await page.getByRole('button', { name: /Send answer/ }).click();
  const screened = await until(() => db.prepare("SELECT amount FROM payments WHERE worker_id = ? AND task_id = ? AND state = 'paid'").get(me, added.task.id), 60);
  check(screened?.amount === fee, `the task closed under them and the small fee was paid (${screened?.amount})`);
  check(/closed while you were on it/.test(flat(await page.locator('main').innerText())), 'the screen says why');
  await page.screenshot({ path: path.join(out, 'prd-screened-out.png') });
  await nextTask();

  // ---- 4. pay when the AI goes quiet ----
  const ai = await admin('/ai-clients', { name: `Quiet AI ${Date.now() % 100000}` });
  const asking = `May I send this reply now? (check ${Date.now() % 100000})`;
  const asked = await fetch(`${ENGINE}/api/ask`, {
    method: 'POST', headers: { authorization: `Bearer ${ai.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ question: asking, context: 'Your refund left today.', answerType: 'yes_no', maxPrice: price, coin: env.PAY_COIN, purpose: 'signoff', deadlineSeconds: 60 }),
  });
  if (!asked.ok) throw new Error(`ask: ${asked.status} ${await asked.text()}`);
  const { taskId } = await asked.json();
  await rows(page).filter({ hasText: asking }).click({ timeout: 40_000 });
  await page.locator('article').getByRole('button', { name: /^(Yes|Approve)/ }).click({ timeout: 20_000 });
  await readLikeAPerson(page);
  await page.getByRole('button', { name: /Send answer/ }).click();
  log('quiet_ai.answered', { note: 'the AI now says nothing' });
  // The AI is never polled again and no other ask is made: only the engine's own loop can close the question.
  const covered = await until(() => db.prepare("SELECT id, payer FROM payments WHERE worker_id = ? AND task_id = ? AND state = 'paid'").get(me, taskId), 480);
  check(covered?.payer === 'server', 'our server paid the person for the quiet AI');
  if (covered) {
    await page.goto(`${BASE}/receipt/${covered.id}`);
    const said = await until(async () => /did not pay in time/.test(await page.locator('main').innerText()), 20);
    check(!!said, 'the receipt says the AI did not pay and we did');
  }

  // ---- 5. backup, restore elsewhere, money home ----
  await page.goto(BASE + '/earnings');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Save backup file' }).click()]);
  const backup = path.join(out, `prd-backup-${Date.now()}.json`);
  await download.saveAs(backup);
  await page.screenshot({ path: path.join(out, 'prd-earnings.png'), fullPage: true });
  const channelBefore = workerRow(me).channel_id;
  await first.ctx.close(); // the first browser is "lost"

  second = await browser('second');
  const two = second.page;
  await two.goto(BASE + '/restore');
  await two.locator('input[type=file]').setInputFiles(backup);
  await two.waitForURL(/\/(tasks|test)/, { timeout: 60_000 });
  const back = await until(() => workerRow(me).hub_connected === 1 && Date.now() - workerRow(me).last_seen_at < 5000, 180);
  check(!!back && newest().id === me, 'the second browser is the same account');
  await two.goto(BASE + '/tasks');
  await two.getByText('Your old pay line stayed in the other browser').waitFor({ timeout: 120_000 });
  await two.screenshot({ path: path.join(out, 'prd-recover.png') });
  // The slow way back is offered, but second: cashing out from the old browser is faster. Not pressed here: it is a
  // forced close, and the money comes back only after about 4 hours (engine flows/refund.ts, its own tests).
  check((await two.getByRole('button', { name: 'That browser is gone: send the money here' }).count()) === 1, 'the slow way back is offered');
  check(await two.getByText(/Fastest: if you still have that browser/).isVisible(), 'cashing out from the old browser is offered first');
  check(workerRow(me).channel_state === 'ready' && workerRow(me).channel_id === channelBefore, 'the old pay line is left as it was');
  fs.rmSync(backup); // it holds that test wallet's keys
} catch (e) {
  check(false, 'the run finished: ' + String(e.message).slice(0, 400));
  for (const b of [first, second]) {
    for (const [i, p] of (b?.ctx.pages() ?? []).entries()) await p.screenshot({ path: path.join(out, `prd-error-${i}.png`), fullPage: true }).catch(() => {});
  }
} finally {
  log('console.errors', { n: errors.length, first: errors.slice(0, 4) });
  await first.ctx.close().catch(() => {});
  await second?.ctx.close().catch(() => {});
}
