// The website's own "Ask people" page on the REAL stack: a buyer with no code and no key asks, the demo robot
// answers and is named as the robot; then the buyer invites a person, asks only them, and reads their answer.
// Also checks every public page on a phone and a desktop: no console errors, nothing wider than the screen.
// Usage (from app/): node tests/e2e/ask-page.mjs [baseUrl]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results', 'ask-page');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const db = new (require('better-sqlite3'))(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data }));
let failed = 0;
const check = (name, ok, data = {}) => {
  if (!ok) failed += 1;
  log(ok ? 'PASS' : 'FAIL', { check: name, ...data });
};
const errors = [];
const watch = (page, name) => {
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
};
const rows = () => db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id ORDER BY length(t.question) DESC').all();

async function answerShown(page) {
  const card = page.locator('article').first();
  const text = await card.innerText();
  const row = rows().find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  if (!row) throw new Error('unknown question: ' + text.slice(0, 100));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^Yes/ : /^No/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

const browser = await chromium.launch();
let worker;
try {
  // ---- every public page, phone and desktop ----
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    watch(page, size);
    for (const [name, url] of [['home', '/'], ['ask', '/ask'], ['browse', '/browse'], ['terms', '/terms'], ['privacy', '/privacy']]) {
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      await sleep(1200);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${size} ${name}: nothing wider than the screen`, wide <= 0, wide > 0 ? { by: wide } : {});
      await page.screenshot({ path: path.join(out, `${size}-${name}.png`), fullPage: true });
      if (name === 'home') {
        await page.screenshot({ path: path.join(out, `${size}-home-first.png`) });
        const button = await page.getByRole('button', { name: 'Ask a person' }).boundingBox();
        check(`${size} home: the ask button is on the first screen`, button !== null && button.y + button.height <= viewport.height, { bottom: button && Math.round(button.y + button.height) });
      }
    }
    await page.close();
  }

  // ---- a buyer with no key ----
  const buyer = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  watch(buyer, 'buyer');
  await buyer.goto(BASE + '/');
  await buyer.getByLabel('Your question for a real person').fill('Is "see you tonight" friendly enough for a customer?');
  await buyer.getByRole('button', { name: 'Ask a person' }).click();
  await buyer.waitForURL(/\/ask\?q=/);
  check('the front page question arrives on the ask page', (await buyer.getByRole('textbox', { name: 'Your question', exact: true }).inputValue()).includes('see you tonight'));
  const send = async () => {
    await buyer.getByRole('button', { name: 'Next', exact: true }).click();
    await buyer.getByRole('button', { name: 'Send to people' }).click();
  };
  await buyer.getByRole('button', { name: 'Next', exact: true }).click();
  await send();
  const result = buyer.getByRole('region', { name: 'Result' });
  await result.waitFor({ timeout: 20_000 });
  await buyer.screenshot({ path: path.join(out, 'buyer-1-waiting.png') });
  await result.getByText(/Paid/).waitFor({ timeout: 90_000 });
  await result.getByText(/demo robot/i).first().waitFor({ timeout: 20_000 });
  check('a robot answer is named as the robot', true);
  await buyer.screenshot({ path: path.join(out, 'buyer-2-robot.png'), fullPage: true });

  // ---- their own person ----
  await buyer.getByRole('button', { name: 'Make an invite link' }).click();
  const link = await buyer.getByText(/\/join\//).innerText();
  check('an invite link is shown', /\/join\/[A-Za-z0-9_-]{16}$/.test(link.trim()));

  const ctx = await chromium.launchPersistentContext(path.join(out, 'profile-worker'), { headless: true, viewport: { width: 390, height: 844 } });
  worker = ctx;
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  watch(page, 'worker');
  await page.goto(BASE + new URL(link.trim()).pathname);
  await page.getByRole('button', { name: 'Join the group' }).click({ timeout: 180_000 });
  await page.getByRole('link', { name: 'Take the short test' }).click();
  await page.waitForURL(/\/test/);
  await page.locator('article, button').first().waitFor();
  const begin = page.getByRole('button', { name: /start the test|begin|start/i }).first();
  if (await begin.isVisible().catch(() => false)) await begin.click();
  for (let i = 0; i < 3; i++) {
    await page.locator('article').first().waitFor();
    await answerShown(page);
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await page.getByText(/right/).first().waitFor({ timeout: 30_000 });
  await page.goto(BASE + '/tasks');
  for (let i = 0; i < 150; i++) {
    if (db.prepare('SELECT channel_state FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get().channel_state === 'ready') break;
    await sleep(2000);
  }

  const question = 'Which greeting should we print on the box?';
  await buyer.goto(BASE + '/ask');
  await buyer.getByRole('button', { name: 'Start with an empty form' }).click();
  await buyer.getByRole('button', { name: 'Pick one' }).click();
  await buyer.getByRole('textbox', { name: 'Your question', exact: true }).fill(question);
  await buyer.getByLabel('Option 1', { exact: true }).fill('Welcome home');
  await buyer.getByLabel('Option 2', { exact: true }).fill('Hello there');
  await buyer.getByRole('button', { name: 'Next', exact: true }).click();
  await buyer.getByLabel('Who may answer').selectOption('mine');
  await buyer.getByText(/can answer now/).waitFor({ timeout: 20_000 });
  check('the preview says who can answer', true);
  await send();

  const task = page.locator('main ul li button', { hasText: 'greeting should we print' }).first();
  await task.waitFor({ timeout: 40_000 });
  await task.click();
  await page.locator('article').first().waitFor();
  await readLikeAPerson(page);
  await page.locator('article [role=group] button').nth(0).click();
  await page.getByRole('button', { name: /Send answer/ }).click();
  await page.getByText(/Paid in/).first().waitFor({ timeout: 60_000 });

  await result.getByText(/1 of 1/).waitFor({ timeout: 60_000 });
  check('the buyer sees their own person’s answer', true);
  check('no robot note on a person’s answer', (await result.getByText(/demo robot/i).count()) === 0);
  await buyer.screenshot({ path: path.join(out, 'buyer-3-team.png'), fullPage: true });

  const download = buyer.waitForEvent('download');
  await buyer.getByRole('button', { name: 'Download as CSV' }).click();
  const csv = fs.readFileSync(await (await download).path(), 'utf8');
  check('the CSV holds the answer', csv.includes(question) && csv.includes('Welcome home'));
} catch (e) {
  check('run finished', false, { message: String(e.message).slice(0, 500) });
} finally {
  log('console_errors', { count: errors.length, errors: errors.slice(0, 8) });
  await worker?.close();
  await browser.close();
  fs.rmSync(path.join(out, 'profile-worker'), { recursive: true, force: true });
  log('done', { failed });
  process.exit(failed ? 1 : 0);
}
