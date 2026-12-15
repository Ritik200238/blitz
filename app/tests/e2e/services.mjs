// Services, end to end on the REAL stack: a person adds where they are and a service at their own rate on the
// earnings page (phone size); a poster finds it on the /ai/jobs page by a word and a country, books it, and the
// pay is held; the person sees the job (only they can), writes and sends it; the poster approves; the person is
// paid over Fiber in the pay coin.
// Usage (from app/, everything running, TEXT_TASKS=on): node tests/e2e/services.mjs [baseUrl]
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
  fs.appendFileSync(path.join(out, 'services.jsonl'), line + '\n');
  console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what, data = {}) => { log(ok ? 'check.ok' : 'check.FAILED', { what, ...data }); if (!ok) process.exitCode = 1; };

async function api(method, p, body, headers) {
  const res = await fetch(`${ENGINE}/api${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

/** Waits until every payment to this worker is paid, and returns them; fails the check if any is not. */
async function waitPaid(workerId, count, what) {
  const rows = () => db.prepare(`SELECT id, amount, state, pay_ms FROM payments WHERE worker_id = ? ORDER BY created_at`).all(workerId);
  for (let i = 0; i < 120 && !(rows().length >= count && rows().every((r) => r.state === 'paid')); i++) await sleep(1000);
  const r = rows();
  check(r.length >= count && r.every((x) => x.state === 'paid'), what, { payments: r.map((x) => ({ amount: x.amount, state: x.state, pay_ms: x.pay_ms })) });
  return r;
}

// ---- an AI key, prepaid, with test money: the way our team makes one ----
const key = await api('POST', '/admin/ai-clients', { name: `services e2e ${RUN}`, prepaid: true }, ADMIN);
await api('POST', `/admin/ai-clients/${key.id}/grant`, { amount: env.PAY_COIN === 'cwbtc' ? 0.002 : 200, note: 'services e2e' }, ADMIN);
const AI = { authorization: `Bearer ${key.apiKey}`, 'content-type': 'application/json' };
log('ai.key_made');

// ---- a judge worker ----
const made = await api('POST', '/admin/judge-codes', { label: 'services e2e', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.0005 : 5 }, ADMIN);
const ctx = await chromium.launchPersistentContext(path.join(out, 'profile-services-' + Date.now()), {
  headless: true,
  viewport: { width: 420, height: 900 },
});
const worker = ctx.pages()[0] ?? (await ctx.newPage());
const watch = (page, name) => {
  page.on('console', (m) => { if (m.type() === 'error') log('console.error', { page: name, text: m.text().slice(0, 300) }); });
  page.on('pageerror', (e) => log('page.error', { page: name, text: String(e.message).slice(0, 300) }));
};
watch(worker, 'worker');
const shot = (page, name) => page.screenshot({ path: path.join(out, `services-${name}.png`), fullPage: true });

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

const drawPhoto = async (page) => Buffer.from(await page.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 900; c.height = 1200;
  const g = c.getContext('2d');
  g.fillStyle = '#fafafa'; g.fillRect(0, 0, 900, 1200);
  for (let i = 0; i < 180; i++) {
    g.fillStyle = `hsl(${Math.random() * 360} 30% ${30 + Math.random() * 50}%)`;
    g.fillRect(Math.random() * 900, Math.random() * 1200, 20 + Math.random() * 160, 10 + Math.random() * 60);
  }
  g.fillStyle = '#111'; g.font = 'bold 70px monospace'; g.fillText('RECEIPT', 260, 140);
  g.font = '50px monospace'; g.fillText('Bus ticket   2.50', 120, 400); g.fillText('TOTAL        2.50', 120, 520);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}), 'base64');

try {
  // ---- the person opens their link, passes the test, gets a pay line ----
  await worker.goto(BASE + made.link);
  await worker.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await worker.waitForURL(/\/test/, { timeout: 180_000 });
  await worker.getByRole('button', { name: /start the test|begin|start/i }).first().click({ timeout: 30_000 });
  for (let i = 0; i < 3; i++) {
    await worker.locator('article').first().waitFor();
    await answerKnown(worker);
    await worker.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await worker.getByRole('button', { name: /task/i }).last().click({ timeout: 30_000 });
  await worker.waitForURL(/\/tasks/);
  const me = db.prepare(`SELECT id, channel_state FROM workers ORDER BY created_at DESC LIMIT 1`).get();
  const state = () => db.prepare('SELECT channel_state FROM workers WHERE id = ?').get(me.id).channel_state;
  for (let i = 0; i < 90 && state() !== 'ready'; i++) await sleep(4000);
  check(state() === 'ready', 'the pay line is ready');


  // ---- the person adds where they are and a service ----
  await worker.goto(BASE + '/earnings');
  await worker.getByRole('heading', { name: 'Where you are (optional)' }).waitFor({ timeout: 30_000 });
  await worker.getByLabel('Country').selectOption('KE');
  await worker.getByLabel('City (optional)').fill('Nairobi');
  await worker.getByRole('button', { name: 'Save where you are' }).click();
  await worker.getByText('Shown now: Nairobi, Kenya').waitFor({ timeout: 20_000 });
  const TITLE = `Proofread a short text in Swahili or English (run ${RUN})`;
  await worker.getByLabel('What you offer').fill(TITLE);
  await worker.getByLabel('A few words about it').fill('Signs, menus and short messages. I check spelling and tone.');
  await worker.getByRole('button', { name: 'Add this service' }).click();
  await worker.getByText(TITLE).waitFor({ timeout: 20_000 });
  await shot(worker, '1-profile');
  check(true, 'the person added a place and a service on the earnings page');

  // ---- the poster finds and books it ----
  const poster = await ctx.newPage();
  watch(poster, 'poster');
  await poster.setViewportSize({ width: 1000, height: 1000 });
  await poster.goto(BASE + '/ai/jobs');
  await poster.locator('#key').fill(key.apiKey);
  await poster.getByRole('button', { name: 'Open my jobs' }).click();
  await poster.getByLabel('What you need').fill('proofread');
  await poster.getByLabel('Where (optional)').selectOption('KE');
  await poster.getByRole('button', { name: 'Find people' }).click();
  const row = poster.locator('li', { hasText: TITLE }).last();
  await row.waitFor({ timeout: 20_000 });
  check((await poster.locator('section[aria-labelledby=book]').innerText()).includes('Nairobi, Kenya'), 'the poster sees where the person chose to say they are');
  await row.getByRole('button', { name: 'Book', exact: true }).click();
  await row.getByLabel('What you need from them').fill(`Please proofread our two-line shop sign: "Karibu! Fresh bread every morning." (run ${RUN})`);
  await shot(poster, '2-book');
  await row.getByRole('button', { name: 'Book and hold the pay' }).click();
  // The service row also shows the title: wait for the job itself to exist.
  const findBooked = () => db.prepare('SELECT id, price, workers_needed FROM tasks WHERE question = ? ORDER BY created_at DESC LIMIT 1').get(TITLE);
  let booked = findBooked();
  for (let i = 0; i < 40 && !booked; i++) { await sleep(500); booked = findBooked(); }
  await poster.locator('section[aria-labelledby=list]').getByText(TITLE, { exact: false }).first().waitFor({ timeout: 20_000 });
  check(!!booked && booked.workers_needed === 1, 'the booking is a job for one person', { price: booked?.price });
  log('poster.booked');

  // ---- the person does it ----
  await worker.bringToFront();
  await worker.goto(BASE + '/tasks');
  const jobRow = worker.locator('main ul li button', { hasText: TITLE });
  await jobRow.waitFor({ timeout: 60_000 });
  await jobRow.click();
  await worker.locator('textarea').first().fill('Looks good. One fix: "Karibu! Fresh bread every morning" reads well; add a full stop after "morning".');
  await sleep(6_000); // the server refuses a piece sent within 5 s of opening
  await worker.getByRole('button', { name: /Send answer/ }).click();
  await worker.getByText(/AI|review|sent/i).first().waitFor({ timeout: 30_000 });
  log('worker.sent');

  // ---- the poster approves; the person is paid over Fiber ----
  await poster.bringToFront();
  await poster.reload();
  await poster.locator('section[aria-labelledby=list]').getByText(TITLE, { exact: false }).first().click();
  await poster.getByText('Waiting for your review', { exact: true }).waitFor({ timeout: 30_000 });
  await poster.getByRole('button', { name: /Approve and pay/ }).click();
  await poster.getByText('Approved and paid', { exact: true }).waitFor({ timeout: 30_000 });
  await worker.bringToFront();
  const paid = await waitPaid(me.id, 1, 'the booked service is paid over Fiber');
  check(paid.some((p) => p.amount === booked.price), 'paid at the person\'s own rate', { amount: paid.map((p) => p.amount) });
  await shot(worker, '3-paid');
} catch (e) {
  log('error', { message: String(e?.message ?? e).slice(0, 500) });
  process.exitCode = 1;
} finally {
  await ctx.close();
  db.close();
}
