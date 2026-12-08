// What the "Your old pay line stayed in the other browser" notice tells a person to do, tried for real on testnet:
// a new person is paid, saves a backup, opens it in a second browser (which has no pay line), then goes back to
// the first browser and cashes out. The chain must show the money at the person's own address.
// Usage (from app/, with engine and website running): node tests/e2e/restore-return.mjs [baseUrl]
// Takes about 7 minutes. Writes screenshots to tests/e2e/results/ (git-ignored).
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

const profile = (name) => path.join(out, `profile-return-${name}-${t0}`);
const browser = async (name) => {
  const ctx = await chromium.launchPersistentContext(profile(name), { headless: true, viewport: { width: 390, height: 844 }, acceptDownloads: true });
  return { ctx, page: ctx.pages()[0] ?? (await ctx.newPage()) };
};
const newest = () => db.prepare('SELECT * FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get();
const workerRow = (id) => db.prepare('SELECT * FROM workers WHERE id = ?').get(id);
const chain = async (method, params) => (await (await fetch('https://testnet.ckb.dev', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
})).json()).result;

const backup = path.join(out, `return-backup-${t0}.json`);
let open;
try {
  const res = await fetch(`${ENGINE}/api/admin/judge-codes`, {
    method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'restore-return test', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }),
  });
  const { link } = await res.json();

  open = await browser('first');
  let page = open.page;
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
  const paid = await until(() => db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state = 'paid'").get(me), 330);
  check(!!paid, 'the new person was paid');
  // Never close a browser with money in flight: after about 30 s Fiber would close the line by force.
  const quiet = await until(() => !db.prepare("SELECT 1 FROM payments WHERE worker_id = ? AND state IN ('awaiting_invoice', 'invoiced', 'paying')").get(me), 90);
  check(!!quiet, 'no payment is in flight');
  await sleep(3000);

  await page.getByRole('link', { name: /Earnings/ }).first().click().catch(() => page.goto(BASE + '/earnings'));
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Save backup file' }).click()]);
  await download.saveAs(backup);
  const channel = workerRow(me).channel_id;
  await open.ctx.close();

  open = await browser('second');
  page = open.page;
  await page.goto(BASE + '/restore');
  await page.locator('input[type=file]').setInputFiles(backup);
  await page.waitForURL(/\/(tasks|test)/, { timeout: 60_000 });
  await page.goto(BASE + '/tasks');
  await page.getByText('Your old pay line stayed in the other browser').waitFor({ timeout: 150_000 });
  await page.screenshot({ path: path.join(out, 'return-notice.png') });
  log('second_browser.notice_shown');
  check(workerRow(me).channel_state === 'ready' && workerRow(me).channel_id === channel, 'the old pay line is left as it was');
  await open.ctx.close();
  await sleep(5000);

  open = await browser('first');
  page = open.page;
  await page.goto(BASE + '/earnings');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Cash out' && !b.disabled), null, { timeout: 200_000 });
  await page.getByRole('button', { name: 'Cash out', exact: true }).click();
  await page.getByRole('button', { name: /^Yes, cash out/ }).click();
  log('first_browser.cash_out_started');
  await page.getByText(/^(Cashed out|Cash out sent|Cash out did not go through|Cash out is taking much longer|Your pay line was closed by force)/).first().waitFor({ timeout: 240_000 });
  await page.screenshot({ path: path.join(out, 'return-cash-out.png'), fullPage: true });
  const href = await page.getByRole('link', { name: /See the transfer/ }).getAttribute('href').catch(() => null);
  const txHash = href?.split('/').pop() ?? null;
  check(!!txHash, 'a transfer is shown');
  if (txHash) {
    let tx = null;
    for (let i = 0; i < 40 && tx?.tx_status?.status !== 'committed'; i++) {
      tx = await chain('get_transaction', [txHash]);
      if (tx?.tx_status?.status !== 'committed') await sleep(5000);
    }
    const mine = JSON.parse(workerRow(me).lock_script);
    const got = tx?.transaction?.outputs.find((o) => o.lock.args === mine.args);
    log('chain', { txHash, status: tx?.tx_status?.status, ownAddressGotCkb: got ? Number(BigInt(got.capacity)) / 1e8 : 0 });
    check(!!got && tx.tx_status.status === 'committed', 'the money reached the person’s own address');
  }
} catch (e) {
  check(false, 'the run finished: ' + String(e.message).slice(0, 400));
} finally {
  await open?.ctx.close().catch(() => {});
  fs.rmSync(backup, { force: true }); // it holds that test wallet's keys
}
