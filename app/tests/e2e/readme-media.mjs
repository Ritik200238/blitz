// Records the pictures in the README from the REAL stack (real screens, engine, Fiber nodes, browser wallet, test
// money), so every GIF shows something that really happened:
//   paid.gif     a new person answers a task and is paid over Fiber, the time on screen
//   receipt.gif  that payment's receipt, and "Check it yourself" run in the browser
//   shots/*.png  the main screens, for the README's pictures
// It answers like worker-flow.mjs (known answers read from the engine's database: a test-only shortcut).
// Usage (from app/): node tests/e2e/readme-media.mjs [baseUrl]    needs ffmpeg on PATH
//   --after <paymentId>   skip the earning part: record that receipt and the screens again, with the wallet
//                         (browser profile) the last full run left behind
// Writes to tests/e2e/results/readme/ (git-ignored); copy what you keep into docs/readme/.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results', 'readme');
const afterIdx = process.argv.indexOf('--after');
const AFTER = afterIdx > 0 ? process.argv[afterIdx + 1] : null;
if (AFTER) process.argv.splice(afterIdx, 2);
if (!AFTER) fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(path.join(out, 'video'), { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'shots'), { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const db = new (require('better-sqlite3'))(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };

let rows = [];
const loadRows = () => {
  rows = db.prepare(`SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id`).all();
  rows.sort((a, b) => b.question.length + (b.context ?? '').length - a.question.length - (a.context ?? '').length);
};
loadRows();
const find = (text) => rows.find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
const lookup = (text) => find(text) ?? (loadRows(), find(text));

async function answerShown(page) {
  const card = page.locator('article').first();
  const row = lookup(await card.innerText());
  if (!row) throw new Error('question not in the database');
  const known = row.answer == null ? null : JSON.parse(row.answer);
  await readLikeAPerson(page);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^Yes/ : /^No/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

/** Cuts [from, to] seconds of a recording into a small looping GIF (two-pass palette: sharp text, few colours). */
function gif(video, from, to, file, width = 960) {
  const vf = `fps=12,scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(Math.max(0, from)), '-t', String(to - from), '-i', video, '-vf', vf, file]);
  console.log(`  ${path.basename(file)}: ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
}

const ctx = await chromium.launchPersistentContext(path.join(out, 'profile'), {
  headless: true, viewport: VIEW, recordVideo: { dir: path.join(out, 'video'), size: VIEW },
});
const t0 = Date.now();
const at = () => (Date.now() - t0) / 1000;
const page = ctx.pages()[0] ?? (await ctx.newPage());
const marks = {};
const worker = () => db.prepare(`SELECT id, channel_state FROM workers ORDER BY created_at DESC LIMIT 1`).get();
try {
  if (!AFTER) {
    await page.goto(BASE + '/');
    await page.getByRole('link', { name: /Start earning/ }).first().click();
    await page.waitForURL(/\/test/, { timeout: 180_000 });
    const begin = page.getByRole('button', { name: /start the test|begin|start/i }).first();
    if (await begin.isVisible().catch(() => false)) await begin.click();
    for (let i = 0; i < 3; i++) {
      await page.locator('article').first().waitFor();
      await answerShown(page);
      await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
    }
    await page.getByText(/right/).first().waitFor({ timeout: 30_000 });
    console.log(`test passed at ${at().toFixed(0)} s; waiting for the pay line`);

    // Wait until the pay line is ready, then answer: the next answer is paid while the camera runs.
    for (const end = Date.now() + 10 * 60_000; worker().channel_state !== 'ready' && Date.now() < end; ) await sleep(3000);
    if (worker().channel_state !== 'ready') throw new Error('the pay line did not open in 10 minutes');
    console.log(`pay line ready at ${at().toFixed(0)} s`);
    // Pay held while the line opened lands now; let it settle so the next payment is a fresh one on screen.
    await page.goto(BASE + '/tasks');
    await sleep(8000);

    for (let tries = 0; tries < 6 && !marks.paid; tries++) {
      await page.goto(BASE + '/tasks');
      const first = page.locator('main ul li button').first();
      await first.waitFor({ timeout: 60_000 });
      marks.open = at();
      await first.click();
      await page.locator('article').first().waitFor({ timeout: 30_000 });
      await answerShown(page);
      marks.send = at();
      await page.getByRole('button', { name: /Send answer/ }).click();
      const paid = await page.getByText(/Paid in/).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      if (paid) marks.paid = at();
      await sleep(3500);
    }
    if (!marks.paid) throw new Error('no answer was paid on screen in 6 tries');
    await page.screenshot({ path: path.join(out, 'shots', 'paid.png') });

  }
  // The receipt of that payment, and the browser checking it.
  const pay = AFTER
    ? db.prepare(`SELECT id, pay_ms FROM payments WHERE id = ?`).get(AFTER)
    : db.prepare(`SELECT id, pay_ms FROM payments WHERE worker_id = ? AND state = 'paid' ORDER BY created_at DESC LIMIT 1`).get(worker().id);
  console.log(`paid in ${pay.pay_ms} ms, receipt ${pay.id}`);
  marks.receipt = at();
  await page.goto(`${BASE}/receipt/${pay.id}`);
  const checkButton = page.getByRole('button', { name: /Check in my browser/ }).first();
  await checkButton.waitFor({ timeout: 30_000 });
  await sleep(1500);
  // Bring the check into view slowly, as a person would scroll to it.
  await page.getByRole('heading', { name: /Check it yourself/ }).scrollIntoViewIfNeeded();
  await sleep(1500);
  await checkButton.click();
  await sleep(1000);
  await page.locator('#swap-check-title').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  await sleep(4000);
  marks.receiptEnd = at();
  await page.screenshot({ path: path.join(out, 'shots', 'receipt.png'), fullPage: true });

  // The other main screens, as a visitor sees them.
  for (const [name, p] of [['home', '/'], ['tasks', '/tasks'], ['earnings', '/earnings'], ['ai', '/ai'], ['ask', '/ask'], ['jobs', '/jobs'], ['people', '/people'], ['browse', '/browse'], ['guide', '/guide']]) {
    await page.goto(BASE + p);
    // A worker page restarts the wallet: wait until it says it is connected, so the picture is the real screen.
    if (['/tasks', '/earnings'].includes(p)) await page.getByText(/^Connected$/).first().waitFor({ timeout: 120_000 }).catch(() => {});
    await sleep(3500);
    await page.screenshot({ path: path.join(out, 'shots', `${name}.png`) });
  }
  fs.writeFileSync(path.join(out, AFTER ? 'marks-after.json' : 'marks.json'), JSON.stringify({ ...marks, payMs: pay.pay_ms, receiptId: pay.id }, null, 2));
} finally {
  const video = await page.video()?.path();
  await ctx.close();
  if (video && (marks.paid || AFTER)) {
    if (marks.paid) gif(video, marks.send - 2.5, marks.paid + 3.5, path.join(out, 'paid.gif'));
    if (marks.receiptEnd) gif(video, marks.receipt + 1, marks.receiptEnd, path.join(out, 'receipt.gif'));
    fs.copyFileSync(video, path.join(out, AFTER ? 'session-after.webm' : 'session.webm'));
  }
}
console.log(JSON.stringify(marks));
