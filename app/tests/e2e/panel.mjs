// Panel vote, end to end on the REAL stack: real screens, real engine, real Fiber nodes, two real browser wallets
// paid in the pay coin.
//   1. The poster opens /ai/jobs, picks Panel vote, fills 2 options (one with a link), a panel of 2, "ask why", and
//      posts it after the cost preview.
//   2. Person A sees the Panel vote tag and the link, picks option 2 with a reason. Person B picks option 1 with no
//      reason. Both are paid over Fiber at once: the minority vote too.
//   3. The AI's status is settled with both answers and the reason; /ai/questions shows the count and the reason;
//      nothing stays held.
// The people are judge workers (opened from judge links) so they can start at once. A real phone is NOT covered.
// Usage (from app/, everything running): node tests/e2e/panel.mjs [baseUrl]
// Writes JSON lines and screenshots to tests/e2e/results/ (git-ignored).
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
const ENGINE = `http://127.0.0.1:${env.PORT ?? 8460}`;
const ADMIN = { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' };
const RUN = Date.now() % 100000;

const t0 = Date.now();
const log = (event, data = {}) => {
  const line = JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data });
  fs.appendFileSync(path.join(out, 'panel.jsonl'), line + '\n');
  console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what, data = {}) => { log(ok ? 'check.ok' : 'check.FAILED', { what, ...data }); if (!ok) process.exitCode = 1; };

async function api(method, p, body, headers) {
  const res = await fetch(`${ENGINE}/api${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 202) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

async function waitPaid(workerId, count, what) {
  const rows = () => db.prepare(`SELECT id, amount, state, pay_ms FROM payments WHERE worker_id = ? ORDER BY created_at`).all(workerId);
  for (let i = 0; i < 120 && !(rows().length >= count && rows().every((r) => r.state === 'paid')); i++) await sleep(1000);
  const r = rows();
  check(r.length >= count && r.every((x) => x.state === 'paid'), what, { payments: r.map((x) => ({ amount: x.amount, state: x.state, pay_ms: x.pay_ms })) });
  return r;
}

// ---- an AI key, prepaid, with test money ----
const key = await api('POST', '/admin/ai-clients', { name: `panel e2e ${RUN}`, prepaid: true }, ADMIN);
await api('POST', `/admin/ai-clients/${key.id}/grant`, { amount: env.PAY_COIN === 'cwbtc' ? 0.001 : 100, note: 'panel e2e' }, ADMIN);
const AI = { authorization: `Bearer ${key.apiKey}`, 'content-type': 'application/json' };
log('ai.key_made');

const questions = db.prepare(`SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t JOIN known_answers k ON k.task_id = t.id`);
async function answerKnown(page) {
  const card = page.locator('article').first();
  const text = await card.innerText();
  const row = questions.all().filter((r) => text.includes(r.question) && (!r.context || text.includes(r.context)))
    .sort((a, b) => (b.context ?? '').length - (a.context ?? '').length)[0];
  if (!row) throw new Error('test question not found: ' + text.slice(0, 120));
  const known = JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: known ? /^Yes/ : /^No/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known).click();
  else for (const d of String(known)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

/** A person from a judge link: test passed, pay line ready. */
async function person(name) {
  const made = await api('POST', '/admin/judge-codes', { label: `panel e2e ${name}`, budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.0002 : 2 }, ADMIN);
  const ctx = await chromium.launchPersistentContext(path.join(out, `profile-panel-${name}-${Date.now()}`), { headless: true, viewport: { width: 400, height: 860 } });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('console', (m) => { if (m.type() === 'error') log('console.error', { page: name, text: m.text().slice(0, 300) }); });
  page.on('pageerror', (e) => log('page.error', { page: name, text: String(e.message).slice(0, 300) }));
  await page.goto(BASE + made.link);
  await page.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await page.waitForURL(/\/test/, { timeout: 180_000 });
  await page.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30_000 });
  for (let i = 0; i < 3; i++) {
    await page.locator('article').first().waitFor();
    await answerKnown(page);
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await page.getByRole('button', { name: /task/i }).last().click({ timeout: 30_000 });
  await page.waitForURL(/\/tasks/);
  const me = db.prepare(`SELECT id FROM workers ORDER BY created_at DESC LIMIT 1`).get();
  const state = () => db.prepare('SELECT channel_state FROM workers WHERE id = ?').get(me.id).channel_state;
  for (let i = 0; i < 90 && state() !== 'ready'; i++) await sleep(4000);
  check(state() === 'ready', `${name}: the pay line is ready`);
  return { ctx, page, id: me.id };
}

const shot = (page, name) => page.screenshot({ path: path.join(out, `panel-${name}.png`), fullPage: true });
const people = [];
try {
  const a = await person('a');
  people.push(a);
  const b = await person('b');
  people.push(b);

  // ---- 1. the poster posts the vote on /ai/jobs ----
  const poster = await a.ctx.newPage();
  await poster.setViewportSize({ width: 1000, height: 1000 });
  await poster.goto(BASE + '/ai/jobs');
  await poster.locator('#key').fill(key.apiKey);
  await poster.getByRole('button', { name: 'Open my jobs' }).click();
  await poster.getByRole('button', { name: 'New job' }).click();
  await poster.getByRole('button', { name: /^Panel vote/ }).click();
  const Q = `Which app icon would you tap first on a crowded home screen? (run ${RUN})`;
  await poster.getByLabel('What people vote on').fill(Q);
  await poster.getByLabel('Option 1', { exact: true }).fill('Round orange');
  await poster.getByLabel('Link for option 1 (optional)').fill('https://example.com/icons/round-orange');
  await poster.getByLabel('Option 2', { exact: true }).fill('Square blue');
  await poster.getByLabel('People on the panel').fill('2');
  await poster.getByRole('button', { name: 'Check the cost' }).click();
  await poster.getByText('Ready to post').waitFor({ timeout: 20_000 });
  log('poster.preview', { text: (await poster.getByText(/Held from your balance now/).innerText()).slice(0, 300) });
  await shot(poster, '1-preview');
  await poster.getByRole('button', { name: 'Post the vote' }).click();
  await poster.getByText('Vote posted').waitFor({ timeout: 20_000 });
  const task = db.prepare('SELECT id, price, workers_needed, panel, ask_reason, option_links FROM tasks WHERE question = ?').get(Q);
  check(task?.panel === 1 && task.ask_reason === 1 && task.workers_needed === 2, 'posted as a panel of 2 that asks why', task);
  const held = (await api('GET', '/prepaid', undefined, AI)).held;
  check(held >= 2 * task.price, 'both places are held', { held, price: task.price });

  // ---- 2. two people vote; both are paid ----
  const vote = async (p, name, option, reason) => {
    await p.page.bringToFront();
    await p.page.goto(BASE + '/tasks');
    const row = p.page.locator('main ul li button', { hasText: Q });
    await row.waitFor({ timeout: 30_000 });
    check((await row.innerText()).includes('Panel vote'), `${name}: the list shows Panel vote`);
    await row.click();
    await p.page.getByText('Look at each one before you choose').waitFor({ timeout: 20_000 });
    const link = p.page.getByRole('link', { name: /Round orange/ });
    check((await link.getAttribute('href')) === 'https://example.com/icons/round-orange' && (await link.getAttribute('rel'))?.includes('noopener'), `${name}: the option's link is shown, opened safely`);
    check(await p.page.getByText(/every honest pick is paid/).isVisible(), `${name}: told every pick is paid`);
    await p.page.locator('[role=group] button').nth(option).click();
    if (reason) await p.page.getByLabel(/^Why\?/).fill(reason);
    await shot(p.page, `2-${name}`);
    await sleep(4_000); // not "too fast"
    await p.page.getByRole('button', { name: /Send answer/ }).click();
    await p.page.getByText(/paid|Paid|sent/).first().waitFor({ timeout: 30_000 });
    log(`${name}.voted`, { option });
  };
  await vote(a, 'a', 1, 'Blue reads as calm and trustworthy next to busy icons.');
  await waitPaid(a.id, 1, 'a: the vote is paid over Fiber');
  await vote(b, 'b', 0);
  await waitPaid(b.id, 1, 'b: the other vote is paid too (a tie: nobody is outvoted)');

  // ---- 3. the AI gets both votes and the reason ----
  let s;
  for (let i = 0; i < 30; i++) { s = await api('GET', `/ask/${task.id}`, undefined, AI); if (s.status === 'settled') break; await sleep(1000); }
  check(s.status === 'settled' && s.answers?.length === 2, 'the AI has both votes', s);
  check(JSON.stringify(s.reasons) === JSON.stringify(['Blue reads as calm and trustworthy next to busy icons.', null]), 'the reason comes with its paid vote, same order', { reasons: s.reasons });
  const bal = await api('GET', '/prepaid', undefined, AI);
  check(bal.held === 0, 'nothing stays held', { held: bal.held });

  await poster.bringToFront();
  await poster.goto(BASE + '/ai/questions');
  // The tab may already hold the key, in which case the form is drawn for a moment and then replaced by the list.
  if (!(await poster.getByText(Q).waitFor({ timeout: 8_000 }).then(() => true, () => false))) {
    await poster.locator('#key').fill(key.apiKey);
    await poster.getByRole('button', { name: /Open|Show|See/ }).first().click();
  }
  await poster.getByText(Q).waitFor({ timeout: 20_000 });
  check(await poster.getByText('Blue reads as calm and trustworthy next to busy icons.').isVisible(), '/ai/questions shows the reason');
  await shot(poster, '3-results');
} catch (e) {
  log('error', { message: String(e.message).slice(0, 600) });
  for (const p of people) for (const [i, pg] of p.ctx.pages().entries()) await shot(pg, `error-${i}`).catch(() => {});
  process.exitCode = 1;
} finally {
  for (const p of people) await p.ctx.close();
}
