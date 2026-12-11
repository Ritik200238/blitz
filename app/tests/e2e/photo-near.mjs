// Photo proof and near-a-place, end to end on the REAL stack: real screens, real engine, real Fiber nodes,
// the demo AI paying from its own wallet, a real browser wallet being paid. A judge worker (photo tasks open to
// judges at once) with the browser's location set to a point in São Paulo; the "camera photo" is a picture the
// script draws, because a desktop has no camera. A real phone camera and phone GPS are NOT covered here.
// Usage (from app/, with everything running): node tests/e2e/photo-near.mjs [baseUrl]
// Writes JSON lines and screenshots to tests/e2e/results/ (git-ignored).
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

const PLACE = { latitude: -23.5558, longitude: -46.662 };
const QUESTION = `Is the pharmacy on this corner open right now? Photo of the door. (run ${Date.now() % 100000})`;
const t0 = Date.now();
const log = (event, data = {}) => {
  const line = JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data });
  fs.appendFileSync(path.join(out, 'photo-near.jsonl'), line + '\n');
  console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { log(ok ? 'check.ok' : 'check.FAILED', { what }); if (!ok) process.exitCode = 1; };

// ---- a judge code, made the same way our team makes one ----
const made = await fetch(`${env.ENGINE_URL ?? `http://127.0.0.1:${env.PORT ?? 8460}`}/api/admin/judge-codes`, {
  method: 'POST',
  headers: { authorization: `Bearer ${env.ADMIN_PASSWORD}`, 'content-type': 'application/json' },
  body: JSON.stringify({ label: 'photo-near test', budgetCoins: env.PAY_COIN === 'cwbtc' ? 0.001 : env.PAY_COIN === 'rusd' ? 2 : 20 }),
});
if (!made.ok) throw new Error(`could not make a judge code: ${made.status} ${await made.text()}`);
const { link } = await made.json();
log('judge.code_made');

const profile = path.join(out, 'profile-photo-' + Date.now());
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true,
  viewport: { width: 420, height: 900 },
  geolocation: { ...PLACE, accuracy: 20 },
  permissions: ['geolocation'],
});
const worker = ctx.pages()[0] ?? (await ctx.newPage());
const watch = (page, name) => {
  page.on('console', (m) => { if (m.type() === 'error') log('console.error', { page: name, text: m.text().slice(0, 300) }); });
  page.on('pageerror', (e) => log('page.error', { page: name, text: String(e.message).slice(0, 300) }));
};
watch(worker, 'worker');
const shot = (page, name) => page.screenshot({ path: path.join(out, `photo-${name}.png`), fullPage: true });

/** A picture with enough detail to be a photo, different on every run. */
const drawPhoto = async (page) => Buffer.from(await page.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#cfd8dc'; g.fillRect(0, 0, 1200, 900);
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `hsl(${Math.random() * 360} 45% ${25 + Math.random() * 55}%)`;
    g.fillRect(Math.random() * 1200, Math.random() * 900, 30 + Math.random() * 220, 20 + Math.random() * 180);
  }
  g.fillStyle = '#1b5e20'; g.fillRect(420, 280, 360, 560);
  g.fillStyle = '#fff'; g.font = 'bold 90px sans-serif'; g.fillText('FARMÁCIA', 380, 230);
  g.font = 'bold 60px sans-serif'; g.fillText('ABERTO', 480, 520);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1];
}), 'base64');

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

try {
  // ---- the judge opens their link, starts, passes the test ----
  await worker.goto(BASE + link);
  await worker.getByRole('link', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  await worker.waitForURL(/\/test/, { timeout: 180_000 });
  log('worker.wallet_ready');
  const begin = worker.getByRole('button', { name: /start the test|begin|start/i }).first();
  await begin.click({ timeout: 30_000 });
  for (let i = 0; i < 3; i++) {
    await worker.locator('article').first().waitFor();
    await answerKnown(worker);
    await worker.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await worker.getByRole('button', { name: /task/i }).last().click({ timeout: 30_000 });
  await worker.waitForURL(/\/tasks/);
  const me = db.prepare(`SELECT id, judge_code, channel_state FROM workers ORDER BY created_at DESC LIMIT 1`);
  check(me.get().judge_code != null, 'the new worker is a judge worker');

  // The pay line has to be open before an answer can be offered to the AI.
  for (let i = 0; i < 90 && me.get().channel_state !== 'ready'; i++) await sleep(4000);
  log('worker.pay_line', { state: me.get().channel_state });
  check(me.get().channel_state === 'ready', 'the pay line is ready');

  // ---- the AI asks: photo, near a place ----
  const ai = await ctx.newPage();
  watch(ai, 'ai');
  await ai.setViewportSize({ width: 900, height: 900 });
  await ai.goto(BASE + '/ai');
  await ai.locator('#q').fill(QUESTION);
  await ai.getByRole('button', { name: 'With a photo' }).click();
  await ai.getByRole('button', { name: 'Near a place' }).click();
  await ai.getByLabel('Latitude, longitude of the place').fill(`${PLACE.latitude}, ${PLACE.longitude}`);
  await shot(ai, '1-ai-form');
  await ai.getByRole('button', { name: /^Ask a person/ }).click();
  log('ai.asked');

  // ---- the worker finds it only after sharing where they are ----
  await worker.bringToFront();
  await worker.getByRole('button', { name: 'Check near me' }).waitFor({ timeout: 30_000 });
  check(!(await worker.locator('main').innerText()).includes(QUESTION), 'the near task is hidden before sharing location');
  await shot(worker, '2-check-near-me');
  await worker.getByRole('button', { name: 'Check near me' }).click();
  const row = worker.locator('main ul li button', { hasText: QUESTION });
  await row.waitFor({ timeout: 20_000 });
  await shot(worker, '3-list');
  await row.click();
  await worker.locator('article').first().waitFor();
  await worker.locator('article').getByRole('button', { name: /^Yes/ }).click();
  const send = worker.getByRole('button', { name: /Send answer/ });
  check(await send.isDisabled(), 'Send is off until there is a photo');
  const jpeg = await drawPhoto(worker);
  await worker.locator('input[type=file]').setInputFiles({ name: 'door.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await worker.getByText('ready to send with your answer').waitFor({ timeout: 60_000 });
  log('worker.photo_uploaded', { picked_bytes: jpeg.length });
  await shot(worker, '4-photo-ready');
  await readLikeAPerson(worker);
  await send.click();
  await worker.getByText(/Paid in/).first().waitFor({ timeout: 90_000 });
  await shot(worker, '5-paid');
  log('worker.paid', { text: (await worker.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 240) });

  // ---- the AI has the answer and the very photo ----
  await ai.bringToFront();
  await ai.getByText('Unlocked by the payment').waitFor({ timeout: 60_000 });
  await ai.getByText(/matches the locked fingerprint/).waitFor({ timeout: 30_000 });
  await shot(ai, '6-ai-answer-and-photo');
  log('ai.done', { story: (await ai.locator('ol').innerText()).replace(/\s+/g, ' ').slice(0, 900) });

  // ---- what the server kept ----
  const task = db.prepare(`SELECT id FROM tasks WHERE question = ?`).get(QUESTION);
  const answer = db.prepare(`SELECT distance_m, photo_id FROM answers WHERE task_id = ? AND photo_id IS NOT NULL`).get(task.id);
  const photo = db.prepare(`SELECT length(data) bytes, deleted_at FROM photos WHERE id = ?`).get(answer.photo_id);
  log('server.kept', { distance_m: answer.distance_m, photo_bytes: photo.bytes });
  check(answer.distance_m === 0, 'only a rounded distance is stored');
  check(photo.bytes > 0 && photo.bytes <= 1_500_000 && photo.deleted_at === null, 'the photo is stored, within the size limit');
  const payment = db.prepare(`SELECT p.pay_ms, p.amount, p.state FROM payments p WHERE p.worker_id = ? ORDER BY p.created_at DESC LIMIT 1`).get(me.get().id);
  log('server.payment', payment);

  // ---- our team can see and delete it ----
  const admin = await ctx.newPage();
  watch(admin, 'admin');
  await admin.goto(BASE + '/admin');
  await admin.locator('input[type=password]').fill(env.ADMIN_PASSWORD);
  await admin.keyboard.press('Enter');
  await admin.getByRole('tab', { name: 'Photos' }).click({ timeout: 30_000 });
  await admin.getByRole('img', { name: 'A photo sent with a task' }).first().waitFor({ timeout: 30_000 });
  await shot(admin, '7-admin-photos');
  admin.once('dialog', (d) => d.accept());
  await admin.getByRole('button', { name: 'Delete picture' }).first().click();
  // Ask the database until it changes: pictures deleted in earlier runs already read "Deleted" on screen.
  const deletedAt = () => db.prepare(`SELECT deleted_at FROM photos WHERE id = ?`).get(answer.photo_id).deleted_at;
  for (let i = 0; i < 40 && deletedAt() === null; i++) await new Promise((r) => setTimeout(r, 500));
  check(deletedAt() !== null, 'the team deleted the picture');
} catch (e) {
  log('error', { message: String(e.message).slice(0, 600) });
  for (const [i, p] of ctx.pages().entries()) await shot(p, `error-${i}`).catch(() => {});
  process.exitCode = 1;
} finally {
  await ctx.close();
}
