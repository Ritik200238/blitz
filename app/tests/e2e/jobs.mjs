// Jobs, end to end on the REAL stack: real screens, real engine, real Fiber nodes, a real browser wallet being paid
// in the pay coin. Two jobs, one person:
//   1. A Site test posted from the /ai/jobs page (form, preview, post): the person sends a link, a checklist and a
//      bonus claim from the phone screen; the poster approves on the jobs page with the bonus; both are paid.
//   2. A shift ("paid while you work") posted with one API call: the person checks in twice, each check-in paid at
//      once over Fiber; asks money back with a receipt photo (approved, paid); finishes with a report and a bonus
//      claim; the AI approves with the bonus (paid).
// The person is a judge worker (opened from a judge link) so they can start at once. The receipt "photo" is drawn
// by the script: a desktop has no camera. A real phone is NOT covered here.
// Usage (from app/, everything running, TEXT_TASKS=on): node tests/e2e/jobs.mjs [baseUrl]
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
  fs.appendFileSync(path.join(out, 'jobs.jsonl'), line + '\n');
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
const key = await api('POST', '/admin/ai-clients', { name: `jobs e2e ${RUN}`, prepaid: true }, ADMIN);
await api('POST', `/admin/ai-clients/${key.id}/grant`, { amount: env.PAY_COIN === 'cwbtc' ? 0.002 : 200, note: 'jobs e2e' }, ADMIN);
const AI = { authorization: `Bearer ${key.apiKey}`, 'content-type': 'application/json' };
log('ai.key_made');

// ---- a judge worker ----
const made = await api('POST', '/admin/judge-codes', { label: 'jobs e2e', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.0005 : 5 }, ADMIN);
const ctx = await chromium.launchPersistentContext(path.join(out, 'profile-jobs-' + Date.now()), {
  headless: true,
  viewport: { width: 420, height: 900 },
});
const worker = ctx.pages()[0] ?? (await ctx.newPage());
const watch = (page, name) => {
  page.on('console', (m) => { if (m.type() === 'error') log('console.error', { page: name, text: m.text().slice(0, 300) }); });
  page.on('pageerror', (e) => log('page.error', { page: name, text: String(e.message).slice(0, 300) }));
};
watch(worker, 'worker');
const shot = (page, name) => page.screenshot({ path: path.join(out, `jobs-${name}.png`), fullPage: true });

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

  // =========================================================================================
  // 1. Site test, posted and approved on the /ai/jobs page
  // =========================================================================================
  const poster = await ctx.newPage();
  watch(poster, 'poster');
  await poster.setViewportSize({ width: 1000, height: 1000 });
  await poster.goto(BASE + '/ai/jobs');
  await poster.locator('#key').fill(key.apiKey);
  await poster.getByRole('button', { name: 'Open my jobs' }).click();
  await poster.getByRole('button', { name: 'New job' }).click();
  await poster.getByRole('button', { name: /^Site test/ }).click();
  const SITE_Q = `Try our recipe site on your phone and tell us where you got stuck. (run ${RUN})`;
  await poster.getByLabel('The job').fill(SITE_Q);
  await poster.getByLabel(/^Pay per person/).fill(String(env.PAY_COIN === 'cwbtc' ? 6000 : 6));
  await poster.getByText('Picking people, bonuses, money back, timing').click();
  await poster.getByLabel(/^Pays each/).fill(String(env.PAY_COIN === 'cwbtc' ? 300 : 0.3));
  await poster.getByRole('button', { name: 'Check the cost' }).click();
  await poster.getByText('Ready to post').waitFor({ timeout: 20_000 });
  log('poster.preview', { text: (await poster.getByText(/Held from your balance now/).innerText()).slice(0, 300) });
  await shot(poster, '1-post-preview');
  await poster.getByRole('button', { name: 'Post the job' }).click();
  await poster.getByText(SITE_Q).waitFor({ timeout: 20_000 });
  log('poster.posted');

  // the person does it on their phone
  await worker.bringToFront();
  const siteRow = worker.locator('main ul li button', { hasText: SITE_Q });
  await siteRow.waitFor({ timeout: 30_000 });
  check((await siteRow.innerText()).includes('Site test'), 'the list shows the ready product');
  await shot(worker, '2-list');
  await siteRow.click();
  await worker.getByText('About this job', { exact: false }).first().waitFor({ timeout: 20_000 }).catch(() => {});
  await worker.locator('textarea').first().fill('Sign-up froze on the e-mail step until I reloaded. Saving a recipe worked.');
  await worker.locator('input[type=url]').fill('https://recordings.example/run-' + RUN);
  const done = worker.getByRole('button', { name: 'Done', exact: true });
  for (let i = 0; i < (await done.count()); i++) await done.nth(i).click();
  await worker.getByRole('button', { name: 'One more Real bug' }).click();
  // The person asks for more time; the poster gives it on the jobs page; the person sees the answer.
  await worker.getByRole('button', { name: 'Need more time? Ask the AI' }).click({ timeout: 20_000 });
  await worker.getByRole('button', { name: '30 min', exact: true }).click();
  await worker.getByLabel('Why (optional)').fill('My phone battery died for a while');
  await worker.getByRole('button', { name: 'Ask the AI' }).click();
  await worker.getByText('You asked for 30 more minutes', { exact: false }).waitFor({ timeout: 20_000 });
  await poster.bringToFront();
  await poster.getByRole('button', { name: 'Give 30 more minutes' }).click({ timeout: 40_000 });
  await poster.getByText('approved', { exact: true }).waitFor({ timeout: 20_000 });
  await worker.bringToFront();
  await worker.getByText('The AI gave you 30 more minutes.').waitFor({ timeout: 40_000 });
  check(true, 'more time: asked, given on the jobs page, and shown to the person');
  await shot(worker, '3-site-proof');
  await sleep(6_000); // the server refuses a piece sent within 5 s of opening: it was not written
  await worker.getByRole('button', { name: /Send answer/ }).click();
  await worker.getByText(/AI|review|sent/i).first().waitFor({ timeout: 30_000 });
  log('worker.site_sent');

  // the poster approves on the jobs page, with the bonus
  await poster.bringToFront();
  // Posting opened this job's panel; it refreshes by itself.
  await poster.getByText('Waiting for your review', { exact: true }).waitFor({ timeout: 30_000 });
  check(await poster.getByText('https://recordings.example/run-' + RUN).isVisible(), 'the poster sees the link');
  await shot(poster, '4-review');
  await poster.getByRole('button', { name: /Approve and pay/ }).click();
  await poster.getByText('Approved and paid', { exact: true }).waitFor({ timeout: 30_000 });
  log('poster.approved');
  await worker.bringToFront();
  const sitePaid = await waitPaid(me.id, 2, 'the piece and its bonus are paid over Fiber');
  check(sitePaid.some((p) => p.amount === (env.PAY_COIN === 'cwbtc' ? 300 : 30_000_000)), 'the bonus is its own payment');

  // =========================================================================================
  // 2. A shift, posted with one API call: paid at each check-in
  // =========================================================================================
  const SHIFT_Q = `Test our checkout for a quarter hour and note what breaks. (run ${RUN})`;
  // Our least pay per hour (hourlyLeast in contract.ts): 15 written tasks' worth.
  const price = env.PAY_COIN === 'cwbtc' ? 90_000 : 9_000_000_000;
  const posted = await api('POST', '/ask', {
    question: SHIFT_Q,
    answerType: 'text',
    maxPrice: price,
    workers: 1,
    job: {
      preset: 'hourly_expert',
      pay: { type: 'hourly', hours: 0.25, checkInMinutes: 5 },
      bonuses: [{ id: 'win', title: 'Found a blocker', condition: 'A bug that stops checkout', amount: price / 20, maxUnits: 2 }],
      expensesMax: price / 10,
      privateContext: `Test card 4242 4242 4242 4242 (run ${RUN})`,
    },
  }, AI);
  const SHIFT = posted.taskId;
  log('ai.shift_posted', { taskId: SHIFT });
  const before = db.prepare('SELECT COUNT(*) n FROM payments WHERE worker_id = ?').get(me.id).n;

  await worker.goto(BASE + '/tasks');
  const shiftRow = worker.locator('main ul li button', { hasText: SHIFT_Q });
  await shiftRow.waitFor({ timeout: 30_000 });
  check((await shiftRow.innerText()).includes('Paid while you work'), 'the list says paid while you work');
  await shiftRow.click();
  await worker.getByRole('heading', { name: 'Your shift' }).waitFor({ timeout: 20_000 });
  check(await worker.getByText(`Test card 4242 4242 4242 4242 (run ${RUN})`).isVisible(), 'the private brief shows once started');
  await shot(worker, '5-shift-start');

  const checkInOnce = async (n, note) => {
    await worker.getByLabel('What did you do in this stretch?').fill(note);
    const btn = worker.getByRole('button', { name: /Check in and get/ });
    for (let i = 0; i < 400 && (await btn.isDisabled()); i++) await sleep(1000);
    await btn.click();
    await worker.getByText(`Checked in: stretch ${n} is paid`).waitFor({ timeout: 30_000 });
    log('worker.checked_in', { stretch: n });
  };
  await checkInOnce(1, 'Went through the whole checkout on Android; the coupon box is hidden behind the keyboard.');
  await waitPaid(me.id, before + 1, 'check-in 1 is paid over Fiber at once');
  await shot(worker, '6-checked-in');

  // money back, with a receipt photo
  await worker.getByText('Paid for something for the job? Get it back').click();
  await worker.locator('details input[type=file]').setInputFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: await drawPhoto(worker) });
  await worker.getByAltText('Photo 1').waitFor({ timeout: 60_000 });
  await worker.getByLabel(/^Amount, in/).fill(String(env.PAY_COIN === 'cwbtc' ? 250 : 0.25));
  await worker.getByLabel('What you bought').fill('A bus ticket to the test phone shop');
  await worker.getByRole('button', { name: 'Ask for it back' }).click();
  await worker.getByText('Sent. The AI decides').waitFor({ timeout: 20_000 });
  const work = await api('GET', `/ask/${SHIFT}/work`, undefined, AI);
  const claim = work.claims.find((c) => c.state === 'claimed');
  check(claim && claim.photo, 'the AI sees the claim with its receipt photo');
  const photoRes = await fetch(`${ENGINE}/api/ask/${SHIFT}/photos/${claim.photo}`, { headers: AI });
  check(photoRes.ok && photoRes.headers.get('content-type') === 'image/jpeg', 'the AI can open the receipt photo');
  await api('POST', `/ask/${SHIFT}/claims/${claim.claimId}`, { decision: 'approve' }, AI);
  await waitPaid(me.id, before + 2, 'the money back is paid over Fiber');

  await checkInOnce(2, 'Paid with the test card twice; the second time the confirmation page never loaded.');
  await waitPaid(me.id, before + 3, 'check-in 2 is paid over Fiber at once');

  // finish: report and a bonus claim
  await worker.getByLabel('Report (optional)').fill('Two blockers: the hidden coupon box and the confirmation page that never loads.');
  await worker.getByRole('button', { name: 'One more Found a blocker' }).click();
  await worker.getByRole('button', { name: 'One more Found a blocker' }).click();
  await worker.getByRole('button', { name: 'Finish and send report' }).click();
  await sleep(2000);
  await shot(worker, '7-shift-finished');
  const after = await api('GET', `/ask/${SHIFT}/work`, undefined, AI);
  const report = after.submissions[0];
  check(report?.state === 'review' && report.proof?.bonusClaims?.win === 2, 'the report waits for review with the bonus claim', { report: report && { state: report.state, proof: report.proof } });
  check(after.checkIns.length === 2, 'two check-ins listed, each paid');
  await api('POST', `/ask/${SHIFT}/review`, { submissionId: report.submissionId, decision: 'approve', bonuses: { win: 1 } }, AI);
  const all = await waitPaid(me.id, before + 4, 'the bonus is paid over Fiber');

  // ---- what the books say ----
  const bal = await api('GET', '/prepaid', undefined, AI);
  log('ai.balance', { available: bal.available, held: bal.held, balance: bal.balance });
  check(bal.held === 0, 'nothing stays held once both jobs are done');
  const task = db.prepare('SELECT state FROM tasks WHERE id = ?').get(SHIFT);
  check(task.state === 'settled', 'the shift job is done', task);
  log('payments', { all: all.map((p) => ({ amount: p.amount, pay_ms: p.pay_ms })) });
} catch (e) {
  log('error', { message: String(e.message).slice(0, 600) });
  for (const [i, p] of ctx.pages().entries()) await shot(p, `error-${i}`).catch(() => {});
  process.exitCode = 1;
} finally {
  await ctx.close();
}
