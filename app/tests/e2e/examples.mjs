// "Be the AI" examples on the REAL stack, as a visitor with no judge code.
//   1. Nobody online: each ready-made question is answered by the demo robot, and the screen and receipt say so.
//   2. The visitor becomes the person: a new wallet passes the test, presses an example in a second tab,
//      answers it, and the AI screen says a human answered.
// Needs the engine, nodes, demo AI program, demo robot and the built site, and nobody else online.
// Usage (from app/): node tests/e2e/examples.mjs [baseUrl]
// Six examples per address per 10 minutes: running this twice in a row hits that limit.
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
const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data }));
const check = (ok, what) => { log(ok ? 'check.ok' : 'check.FAILED', { what }); if (!ok) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flat = (s) => s.replace(/\s+/g, ' ');

const ctx = await chromium.launchPersistentContext(path.join(out, 'profile-examples-' + Date.now()), { headless: true, viewport: { width: 390, height: 844 } });
const errors = [];
const watch = (page) => page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

/** Presses the example whose card shows `words`, waits for the answer, and returns what the page then says. */
async function press(page, words) {
  await page.goto(BASE + '/ai');
  const card = page.locator('li').filter({ hasText: words });
  await card.getByRole('button', { name: 'Ask this' }).click({ timeout: 30_000 });
  return card;
}
const answerBox = (page) => page.getByRole('region', { name: 'The answer' });

try {
  const ai = ctx.pages()[0] ?? await ctx.newPage();
  watch(ai);

  // ---- 1. nobody online ----
  for (const words of ['We will not be replying again', 'soyez excité', 'Corner Pharmacy']) {
    const started = Date.now();
    await press(ai, words);
    await answerBox(ai).waitFor({ timeout: 90_000 });
    const text = flat(await answerBox(ai).innerText());
    log('example.answered', { words, seconds: Math.round((Date.now() - started) / 1000), text: text.slice(0, 260) });
    check(/Demo robot, not a person/.test(text) && /The robot said/.test(text), `${words}: the screen says it was the robot`);
    check(/we wrote for this example/.test(text), `${words}: the screen says the answer was written in advance`);
    check(!/The human said/.test(text), `${words}: nothing calls it a human`);
  }
  await ai.screenshot({ path: path.join(out, 'examples-robot.png'), fullPage: true });
  await answerBox(ai).getByRole('link', { name: 'See the receipt' }).click();
  await ai.getByText('Our demo robot answered').waitFor({ timeout: 30_000 });
  check(!/A person answered/.test(await ai.locator('main').innerText()), 'the receipt names the robot, not a person');

  // ---- 2. the visitor becomes the person ----
  const me = await ctx.newPage();
  watch(me);
  await me.goto(BASE + '/');
  await me.getByRole('link', { name: /Start earning/ }).first().click();
  await me.waitForURL(/\/test/, { timeout: 180_000 });
  const begin = me.getByRole('button', { name: /start the test|begin|start/i }).first();
  if (await begin.isVisible().catch(() => false)) await begin.click();
  for (let i = 0; i < 3; i++) {
    const card = me.locator('article').first();
    await card.waitFor();
    const text = await card.innerText();
    const row = db.prepare("SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t JOIN known_answers k ON k.task_id = t.id WHERE k.use = 'test'").all()
      .find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
    const known = JSON.parse(row.answer);
    if (row.answer_type === 'yes_no') await card.getByRole('button', { name: known ? /^Yes/ : /^No/ }).click();
    else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known).click();
    else for (const d of String(known)) await card.getByRole('button', { name: d, exact: true }).click();
    await me.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await me.getByText(/right/).first().waitFor({ timeout: 30_000 });
  await me.goto(BASE + '/tasks');
  const newest = db.prepare('SELECT channel_state FROM workers ORDER BY created_at DESC LIMIT 1');
  const joined = Date.now();
  for (let i = 0; i < 90 && newest.get().channel_state !== 'ready'; i++) await sleep(4000);
  check(newest.get().channel_state === 'ready', 'the new person has a pay line');
  log('pay_line.ready', { seconds: Math.round((Date.now() - joined) / 1000) });
  await sleep(8000); // the server counts someone as online once their wallet has synced

  const asked = Date.now();
  await press(ai, 'We will not be replying again');
  const row = me.locator('main ul li button').filter({ hasText: 'We will not be replying' }).first();
  await row.waitFor({ timeout: 40_000 });
  const first = flat(await me.locator('main ul li button').first().innerText());
  check(/We will not be replying/.test(first), 'the AI question is at the top of the list');
  await row.click();
  await me.locator('article').getByRole('button', { name: /Don.t approve|^No/ }).click({ timeout: 20_000 });
  await readLikeAPerson(me);
  await me.getByRole('button', { name: /Send answer/ }).click();
  await answerBox(ai).waitFor({ timeout: 60_000 });
  const text = flat(await answerBox(ai).innerText());
  log('person.answered', { seconds: Math.round((Date.now() - asked) / 1000), text: text.slice(0, 220) });
  check(/The human said/.test(text) && !/robot/i.test(text), 'the AI screen says a human answered, with no robot');
  await me.getByText(/Paid in/).first().waitFor({ timeout: 30_000 }).then(() => check(true, 'the person saw the pay land'), () => check(false, 'the person saw the pay land'));
  await me.screenshot({ path: path.join(out, 'examples-person.png'), fullPage: true });
  await me.goto(BASE + '/tasks');
  await me.locator('main ul li button').first().waitFor({ timeout: 20_000 });
  log('tasks.left', { listed: await me.locator('main ul li button').count() });
  await me.screenshot({ path: path.join(out, 'examples-tasks.png'), fullPage: false });
} catch (e) {
  check(false, 'the run finished: ' + String(e.message).slice(0, 400));
  for (const [i, page] of ctx.pages().entries()) await page.screenshot({ path: path.join(out, `examples-error-${i}.png`), fullPage: true }).catch(() => {});
} finally {
  log('console.errors', { n: errors.length, first: errors.slice(0, 3) });
  await ctx.close();
}
