// The PRD demo target: the judge's whole path works 10 times out of 10 on desktop Chrome.
// Each run is a brand new browser: open the judge link, start, pass the test, do one task, get paid, see the
// receipt, be the AI with a typed question, and open the Inside view.
// Usage (from app/, with everything running): node tests/e2e/judge-runs.mjs [runs=10] [baseUrl]
// PARALLEL=3 starts that many new people at the same moment (the crowd case: pay lines open one at a time).
// SKIP_AI=1 leaves out the "be the AI" and inside steps (they need the demo AI and robot).
// Costs test coins: each run is a new person (starting coins and a pay line).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, devices, firefox, webkit } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results'); fs.mkdirSync(out, { recursive: true });
const RUNS = Number(process.argv[2] ?? 10);
const PARALLEL = Math.max(1, Number(process.env.PARALLEL ?? 1));
const SKIP_AI = process.env.SKIP_AI === '1';
// BROWSER=webkit (the engine inside Safari and every iPhone) or firefox; PHONE=1 uses an iPhone 14 screen and touch.
const BROWSER_ENGINE = { chromium, webkit, firefox }[process.env.BROWSER ?? 'chromium'];
const PHONE = process.env.PHONE === '1';
const { defaultBrowserType: _ignored, ...IPHONE } = devices['iPhone 14'];
const BASE = process.argv[3] ?? 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'engine', '.env'), 'utf8').split(/\r?\n/)
  .filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const ENGINE = env.ENGINE_URL ?? `http://127.0.0.1:${env.PORT ?? 8460}`;

const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), event, ...data }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, seconds) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; }
  return null;
};
const need = (value, what) => { if (!value) throw new Error(what); return value; };

async function judgeLink(label) {
  const res = await fetch(`${ENGINE}/api/admin/judge-codes`, {
    method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label, budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }),
  });
  if (!res.ok) throw new Error(`judge code: ${res.status} ${await res.text()}`);
  return (await res.json()).link;
}

async function answerShown(page) {
  const card = page.locator('article').first();
  await card.waitFor({ timeout: 30_000 });
  const text = await card.innerText();
  const row = db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id').all()
    .sort((a, b) => (b.question + (b.context ?? '')).length - (a.question + (a.context ?? '')).length)
    .find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  need(row, 'question not found: ' + text.slice(0, 100));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^(Yes|Approve)/ : /^(No\b|Don.t)/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

async function run(n) {
  const profile = path.join(out, `profile-judge-${n}-${Date.now()}`);
  const ctx = await BROWSER_ENGINE.launchPersistentContext(profile, { headless: true, ...(PHONE ? IPHONE : { viewport: { width: 1280, height: 800 } }) });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  const took = {};
  let step = 'open the link';
  try {
    const link = await judgeLink(`ten-runs ${n}`);
    const opened = Date.now();
    await page.goto(BASE + link);
    await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
    step = 'take the test';
    await page.waitForURL(/\/test/, { timeout: 180_000 });
    await page.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30_000 });
    for (let i = 0; i < 3; i++) {
      await sleep(8000); // a person reads before tapping
      await answerShown(page);
      await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
    }
    // This person's own row: by the judge code in the link (the newest worker is wrong when several start at once).
    const code = new URL(link, 'http://x').searchParams.get('code');
    const mine = (code && db.prepare('SELECT id FROM workers WHERE judge_code = ? ORDER BY created_at DESC LIMIT 1').get(code)) || db.prepare('SELECT id FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get();
    const me = mine.id;
    step = 'do one task';
    await page.getByRole('button', { name: 'Go to the tasks' }).click({ timeout: 60_000 });
    await page.locator('main ul li button').first().click({ timeout: 30_000 });
    await answerShown(page);
    await readLikeAPerson(page);
    await page.getByRole('button', { name: /Send answer/ }).click();
    step = 'get paid';
    const paid = need(await until(() => db.prepare("SELECT id, paid_at, pay_ms FROM payments WHERE worker_id = ? AND state = 'paid' ORDER BY paid_at LIMIT 1").get(me), 420), 'not paid in 7 minutes');
    took.firstPayS = Math.round((paid.paid_at - opened) / 1000);
    took.payMs = paid.pay_ms;
    step = 'see the receipt';
    await page.goto(`${BASE}/receipt/${paid.id}`);
    await page.getByRole('button', { name: 'Check in my browser' }).click({ timeout: 30_000 });
    await page.getByText('This answer is exactly what this payment’s key unlocks.').waitFor({ timeout: 30_000 });
    if (SKIP_AI) {
      log('run.ok', { n, ...took, consoleErrors: errors.length, errors: errors.slice(0, 3), skippedAi: true });
      return { ok: true, ...took };
    }
    step = 'be the AI';
    await page.goto(`${BASE}/ai`);
    const question = `Would you open an email with this subject? (run ${n}, ${Date.now() % 100000})`;
    await page.getByLabel('Your question').fill(question, { timeout: 30_000 });
    const asked = Date.now();
    await page.getByRole('button', { name: /^Ask a person/ }).click({ timeout: 30_000 });
    await page.getByRole('region', { name: 'The answer' }).waitFor({ timeout: 180_000 });
    took.askToAnswerS = Math.round((Date.now() - asked) / 1000);
    step = 'inside view';
    await page.goto(`${BASE}/inside`);
    await page.getByText('separate node: checked').waitFor({ timeout: 60_000 });
    log('run.ok', { n, ...took, consoleErrors: errors.length, errors: errors.slice(0, 3) });
    return { ok: true, ...took };
  } catch (e) {
    await page.screenshot({ path: path.join(out, `judge-fail-${n}.png`), fullPage: true }).catch(() => {});
    log('run.FAILED', { n, step, why: String(e.message).slice(0, 300), errors: errors.slice(0, 3) });
    return { ok: false, step };
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

const results = [];
for (let n = 1; n <= RUNS; n += PARALLEL) {
  const batch = [];
  for (let k = n; k < n + PARALLEL && k <= RUNS; k++) batch.push(run(k));
  results.push(...(await Promise.all(batch)));
}
const good = results.filter((r) => r.ok);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? null;
log('summary', {
  passed: `${good.length} of ${RUNS}`,
  firstPaySeconds: good.length ? { fastest: Math.min(...good.map((r) => r.firstPayS)), median: median(good.map((r) => r.firstPayS)), slowest: Math.max(...good.map((r) => r.firstPayS)) } : null,
  medianPayMs: median(good.map((r) => r.payMs)),
  medianAskToAnswerS: median(good.map((r) => r.askToAnswerS)),
});
if (good.length !== RUNS) process.exitCode = 1;
