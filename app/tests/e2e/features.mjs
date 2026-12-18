// Every newer feature on the REAL stack (testnet), used the way people use it: a buyer with no code asks each kind
// of question (pictures, stars, order, taps, the 5-second test), one real worker answers and is paid, the buyer
// shares the results; the worker makes a public profile and is asked directly; a job takes a voice recording.
// Screenshots of the public pages on a desktop and a phone, light and dark.
// Usage (from app/): node tests/e2e/features.mjs [baseUrl]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results', 'features');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
const require = createRequire(path.join(repo, 'engine', 'package.json'));
const db = new (require('better-sqlite3'))(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), event, ...data }));
let failed = 0;
const check = (name, ok, data = {}) => {
  if (!ok) failed += 1;
  log(ok ? 'PASS' : 'FAIL', { check: name, ...data });
};
const errors = [];
const watch = (page, name) => {
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} ${new URL(page.url()).pathname}: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
};
const shot = (page, name, full = true) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: full });
/** ONLY=<part of a name> runs just the steps that match (the setup always runs). */
const ONLY = process.env.ONLY;
const step = async (name, run) => {
  if (ONLY && !name.includes(ONLY)) return;
  try {
    await run();
  } catch (e) {
    check(name, false, { message: String(e.message).split('\n').slice(0, 6).join(' | ').slice(0, 600) });
    for (const [i, p] of (ctx?.pages() ?? []).entries()) await shot(p, `failed-${name.replaceAll(' ', '-')}-${i}`).catch(() => undefined);
  }
};

const rows = () => db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id ORDER BY length(t.question) DESC').all();
async function answerTest(page) {
  const card = page.locator('article').first();
  const text = await card.innerText();
  const row = rows().find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  if (!row) throw new Error('unknown question: ' + text.slice(0, 100));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^Yes/ : /^No/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
let ctx;
try {
  // ---- pictures to upload ----
  const art = await browser.newPage({ viewport: { width: 360, height: 440 } });
  await art.goto(`${BASE}/examples/checkout.svg`);
  const pictureFile = path.join(out, 'checkout.png');
  await art.screenshot({ path: pictureFile });
  await art.close();

  // ---- public pages, desktop and phone, light and dark ----
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    for (const scheme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport, colorScheme: scheme });
      const page = await context.newPage();
      watch(page, `${size}-${scheme}`);
      for (const [name, url] of [['home', '/'], ['ask', '/ask'], ['examples', '/examples'], ['people', '/people'], ['jobs', '/jobs'], ['leaderboard', '/leaderboard'], ['browse', '/browse'], ['privacy', '/privacy'], ['guide', '/guide'], ['developers', '/ai']]) {
        await step(`${size} ${scheme} ${name}`, async () => {
          await page.goto(BASE + url, { waitUntil: 'networkidle' });
          await sleep(500);
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          if (wide > 0) check(`${size} ${scheme} ${name}: nothing wider than the screen`, false, { by: wide });
          await shot(page, `${size}-${scheme}-${name}`);
        });
      }
      if (size === 'phone' && scheme === 'light') {
        await step('phone menu', async () => {
          await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
          await page.getByText('Menu', { exact: true }).click();
          await shot(page, 'phone-menu', false);
          await page.getByRole('link', { name: 'Leaderboard' }).first().click();
          await page.waitForURL(/leaderboard/);
          check('the phone menu goes where it says', true);
        });
        await step('theme button', async () => {
          await page.getByRole('button', { name: 'Switch between light and dark' }).click();
          await page.reload();
          check('the theme button is remembered', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
        });
      }
      await context.close();
    }
  }

  // ---- the buyer ----
  const buyer = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  watch(buyer, 'buyer');
  await buyer.goto(`${BASE}/ask`);
  await buyer.getByRole('button', { name: 'Make an invite link' }).click();
  const link = (await buyer.getByText(/\/join\//).innerText()).trim();
  const key = await buyer.evaluate(() => localStorage.getItem('blitz.ask-key'));
  const api = async (p, init = {}) => {
    const res = await fetch(`${BASE}/api${p}`, { ...init, headers: { authorization: `Bearer ${key}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    return { status: res.status, type: res.headers.get('content-type'), body: res.headers.get('content-type')?.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };

  // ---- the worker joins and passes the check ----
  ctx = await chromium.launchPersistentContext(path.join(out, 'profile-worker'), {
    headless: true, viewport: { width: 390, height: 844 }, permissions: ['microphone'],
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  watch(page, 'worker');
  await page.goto(BASE + new URL(link).pathname);
  await page.getByRole('button', { name: 'Join the group' }).click({ timeout: 180_000 });
  await page.getByRole('link', { name: 'Take the short test' }).click();
  await page.waitForURL(/\/test/);
  await page.locator('article, button').first().waitFor();
  const begin = page.getByRole('button', { name: /start the test|begin|start/i }).first();
  if (await begin.isVisible().catch(() => false)) await begin.click();
  for (let i = 0; i < 3; i++) {
    await page.locator('article').first().waitFor();
    await answerTest(page);
    await page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await page.getByText(/right/).first().waitFor({ timeout: 30_000 });
  await page.goto(`${BASE}/tasks`);
  const workerId = () => db.prepare('SELECT id, channel_state, handle FROM workers WHERE is_demo = 0 ORDER BY created_at DESC LIMIT 1').get();
  for (let i = 0; i < 150 && workerId().channel_state !== 'ready'; i++) await sleep(2000);
  check('the worker has a pay line', workerId().channel_state === 'ready', {});
  await shot(page, 'worker-tasks', false);
  check('the phone has a bottom bar', await page.getByRole('navigation', { name: 'Worker pages, bottom' }).isVisible());

  const result = buyer.getByRole('region', { name: 'Result' });
  /** The worker opens the task with these words, answers it with `answer`, and is paid. */
  const work = async (name, words, answer) => {
    await page.goto(`${BASE}/tasks`);
    const task = page.locator('main ul li button', { hasText: words }).first();
    await task.waitFor({ timeout: 90_000 });
    await task.click();
    await page.locator('article').first().waitFor();
    await readLikeAPerson(page);
    await answer(page.locator('article').first());
    await shot(page, `worker-${name}`);
    await page.getByRole('button', { name: 'Send answer', exact: true }).click();
    await page.getByText(/Paid in/).first().waitFor({ timeout: 90_000 });
  };
  /** The buyer goes from a template (or the empty form) to sent, to their team. */
  const askFor = async (name, template, fill) => {
    await buyer.goto(`${BASE}/ask`);
    await buyer.getByRole('button', { name: template }).click();
    await fill();
    await shot(buyer, `buyer-${name}-form`);
    await buyer.getByRole('button', { name: 'Next', exact: true }).click();
    await buyer.getByLabel('Who may answer').selectOption('mine');
    await buyer.getByRole('button', { name: 'Next', exact: true }).click();
    await shot(buyer, `buyer-${name}-check`);
    await buyer.getByRole('button', { name: 'Send to people' }).click();
    await result.waitFor({ timeout: 30_000 });
  };
  const question = () => buyer.getByRole('textbox', { name: 'Your question' });
  const done = async (name, expected) => {
    await result.getByText(/Paid/).first().waitFor({ timeout: 90_000 });
    await shot(buyer, `buyer-${name}-result`);
    const text = await result.innerText();
    check(`${name}: the result is drawn for the buyer`, expected.test(text), expected.test(text) ? {} : { text: text.slice(0, 300) });
  };
  const addPicture = async () => {
    await buyer.locator('input[type=file]').first().setInputFiles(pictureFile);
    await buyer.getByRole('button', { name: 'Remove' }).first().waitFor({ timeout: 30_000 });
  };

  await step('tap', async () => {
    await askFor('tap', /Where would you tap/, addPicture);
    await work('tap', 'You want to pay', async (card) => {
      await card.getByRole('button', { name: /tap a spot/ }).click({ position: { x: 150, y: 200 } });
    });
    await done('tap', /across/);
  });
  await step('rank', async () => {
    await askFor('rank', /Name test/, async () => {
      for (const [i, n] of ['Alpha', 'Bravo', 'Cedar'].entries()) await buyer.getByLabel(`Option ${i + 1}`, { exact: true }).fill(n);
    });
    await work('rank', 'Put these names', async (card) => {
      for (const n of ['Cedar', 'Alpha', 'Bravo']) await card.getByRole('button', { name: new RegExp(n) }).click();
    });
    await done('rank', /1\. Cedar[\s\S]*2\. Alpha[\s\S]*3\. Bravo/);
  });
  await step('rating', async () => {
    await askFor('rating', /App screen feedback/, addPicture);
    await work('rating', 'How easy is this screen', async (card) => {
      await card.getByRole('button', { name: '4 of 5 stars' }).click();
      await card.locator('textarea').fill('The pay button is easy to find.');
    });
    await done('rating', /4\.0[\s\S]*pay button is easy/);
  });
  await step('glance', async () => {
    await askFor('glance', /5-second test/, addPicture);
    await work('glance', 'What is this page for', async (card) => {
      await page.getByRole('button', { name: 'Show me' }).click();
      await shot(page, 'worker-glance-showing', false);
      await page.getByText('The picture is gone').or(card.getByRole('button', { name: /Shopping/ })).first().waitFor({ timeout: 20_000 });
      await card.getByRole('button', { name: /Shopping/ }).click();
    });
    await done('glance', /Shopping\s*1 of 1/);
  });
  await step('multi with option pictures', async () => {
    await askFor('multi', /Start with an empty form/, async () => {
      await buyer.getByRole('button', { name: 'Pick several' }).click();
      await question().fill('Which of these would make you trust this shop?');
      await buyer.getByLabel('Option 1', { exact: true }).fill('A phone number');
      await buyer.getByLabel('Option 2', { exact: true }).fill('Clear prices');
      await buyer.getByLabel('Picture for option 1').setInputFiles(pictureFile);
      await buyer.getByRole('button', { name: 'Remove' }).first().waitFor({ timeout: 30_000 });
    });
    await work('multi', 'trust this shop', async (card) => {
      await card.getByRole('button', { name: /A phone number/ }).click();
      await card.getByRole('button', { name: /Clear prices/ }).click();
    });
    await done('multi', /Clear prices\s*1 of 1/);
  });

  await step('results link', async () => {
    await result.getByRole('button', { name: 'Share these results' }).click();
    const url = (await result.getByRole('link', { name: /\/report\// }).innerText()).trim();
    const stranger = await browser.newPage({ viewport: { width: 390, height: 844 } });
    watch(stranger, 'stranger');
    await stranger.goto(url);
    await stranger.getByText('trust this shop').waitFor();
    await shot(stranger, 'report');
    check('a stranger sees the shared results', (await stranger.getByText('Clear prices').count()) > 0);
    await result.getByRole('button', { name: 'Switch the link off' }).click();
    await result.getByText('switched off').waitFor();
    await stranger.reload();
    check('a switched-off link shows nothing', (await stranger.getByText('trust this shop').count()) === 0);
    await stranger.close();
  });

  await step('describe what you need', async () => {
    await buyer.goto(`${BASE}/ask`);
    await buyer.getByLabel('Describe what you need').fill('Rank "Sunrise", "Harbor" and "Juniper" as cafe names');
    await buyer.getByRole('button', { name: 'Fill in the form' }).click();
    await buyer.getByRole('textbox', { name: 'Your question' }).waitFor({ timeout: 30_000 });
    await shot(buyer, 'buyer-described');
    check('a description fills the form', (await buyer.getByLabel('Option 1', { exact: true }).inputValue()) === 'Sunrise');
  });

  // ---- a public profile, and being asked by name ----
  await step('profile', async () => {
    await page.goto(`${BASE}/profile`);
    await page.getByLabel('Name', { exact: true }).fill('Asha');
    await page.getByLabel('About you').fill('I test shopping apps in Hindi and English.');
    await page.getByLabel('Show my profile to everyone').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Your profile is public').waitFor({ timeout: 20_000 });
    await page.locator('input[type=file]').setInputFiles(pictureFile);
    await page.getByText('Picture saved').waitFor({ timeout: 20_000 });
    await shot(page, 'worker-profile');
    await buyer.goto(`${BASE}/people`, { waitUntil: 'networkidle' });
    await shot(buyer, 'people-with-asha');
    await buyer.locator(`a[href="/ask?only=${workerId().handle}"]`).click();
    await buyer.getByText('Only Asha will see').waitFor({ timeout: 20_000 });
    await buyer.getByRole('button', { name: 'Which do you like' }).click();
    await question().fill('Which greeting should we print on the card?');
    await buyer.getByLabel('Option 1', { exact: true }).fill('Welcome home');
    await buyer.getByLabel('Option 2', { exact: true }).fill('Hello there');
    await buyer.getByRole('button', { name: 'Next', exact: true }).click();
    await buyer.getByRole('button', { name: 'Next', exact: true }).click();
    await buyer.getByRole('button', { name: 'Send to people' }).click();
    await work('asked-by-name', 'print on the card', async (card) => {
      await card.locator('[role=group] button').nth(1).click();
    });
    await done('asked-by-name', /Hello there\s*1 of 1/);
  });

  // ---- a job with a voice recording ----
  await step('recording job', async () => {
    const price = null;
    const asked = await api('/ask', { method: 'POST', body: JSON.stringify({ question: 'Read our greeting aloud and say how it sounds', answerType: 'text', maxPrice: price ?? 600_000_000, job: { proof: { recording: 'audio' } } }) });
    check('the job is posted', asked.status === 202, asked.status === 202 ? {} : { body: asked.body });
    const taskId = asked.body.taskId;
    await buyer.goto(`${BASE}/jobs`, { waitUntil: 'networkidle' });
    await shot(buyer, 'jobs-with-one');
    check('the job is on the jobs board', (await buyer.getByText('Read our greeting aloud').count()) > 0);
    await page.goto(`${BASE}/tasks?open=${taskId}`);
    await page.getByRole('button', { name: 'Start recording' }).click({ timeout: 90_000 });
    await sleep(3000);
    await page.getByRole('button', { name: /^Stop/ }).click();
    await page.getByText('Saved. It is sent with your answer.').waitFor({ timeout: 30_000 });
    await shot(page, 'worker-recording');
    await sleep(15_000); // the server refuses work sent faster than a person could read the task
    await page.getByRole('button', { name: 'Send answer', exact: true }).click();
    let work;
    for (let i = 0; i < 60; i++) {
      work = await api(`/ask/${taskId}/work`);
      if (work.body.submissions?.length) break;
      await sleep(1000);
    }
    const piece = work.body.submissions[0];
    const media = await api(`/ask/${taskId}/media/${piece.proof.recording}`);
    check('the asker can fetch the recording', media.status === 200 && media.type.startsWith('audio/') && media.body.byteLength > 1000, { type: media.type, bytes: media.body.byteLength });
    await buyer.goto(`${BASE}/ai/jobs`, { waitUntil: 'networkidle' });
    await shot(buyer, 'asker-jobs');
    const manage = buyer.getByRole('button', { name: /manage|open|see/i }).first();
    if (await manage.isVisible().catch(() => false)) await manage.click();
    await buyer.getByRole('button', { name: 'Play their recording' }).click({ timeout: 30_000 });
    await buyer.locator('audio').waitFor({ timeout: 30_000 });
    await shot(buyer, 'asker-recording');
    check('the recording plays on the job page', true);
    const paid = await api(`/ask/${taskId}/review`, { method: 'POST', body: JSON.stringify({ submissionId: piece.submissionId, decision: 'approve' }) });
    check('the job is approved', paid.status === 200, paid.status === 200 ? {} : { body: paid.body });
    await sleep(8000);
    await buyer.goto(`${BASE}/leaderboard`, { waitUntil: 'networkidle' });
    await shot(buyer, 'leaderboard-with-asha');
    check('the leaderboard counts an open job', (await buyer.getByText('Asha').count()) > 0);
    await page.goto(`${BASE}/earnings`);
    await sleep(8000);
    await shot(page, 'worker-earnings');
  });
} catch (e) {
  check('run finished', false, { message: String(e.message).slice(0, 600) });
} finally {
  log('console_errors', { count: errors.length, errors: [...new Set(errors)].slice(0, 12) });
  await ctx?.close();
  await browser.close();
  fs.rmSync(path.join(out, 'profile-worker'), { recursive: true, force: true });
  log('done', { failed });
  process.exit(failed ? 1 : 0);
}
