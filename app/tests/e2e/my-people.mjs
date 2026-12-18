// Your own people, on the REAL stack (real screens, engine, Fiber nodes, browser wallets, test money).
// Two people in two browsers: one joins the asker's group by invite link, one does not. A sign-off then goes to the
// member only, is paid, and its receipt is private to everyone else. A report takes a task off a person's list.
// Usage (from app/): node tests/e2e/my-people.mjs [baseUrl]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readLikeAPerson } from './pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const out = path.join(here, 'results', 'my-people');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const BASE = process.argv[2] ?? 'http://localhost:3000';
const API = 'http://127.0.0.1:8460/api';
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

// A real (not free) prepaid key, made with the engine's own command line. Its key is never printed.
const tsx = (...args) => execFileSync('npx', ['tsx', 'src/flows/ask.ts', ...args], { cwd: path.join(repo, 'engine'), encoding: 'utf8' });
const made = tsx('new-client', 'Acme Support', '--prepaid');
const clientId = /AI client (ai_\S+)/.exec(made)[1];
const apiKey = /blitz_[A-Za-z0-9_-]+/.exec(made)[0];
tsx('grant', clientId, '200');
const ai = async (method, url, body) => {
  const r = await fetch(`${API}${url}`, { method, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};

const rows = () => db.prepare('SELECT t.question, t.context, t.answer_type, k.answer FROM tasks t LEFT JOIN known_answers k ON k.task_id = t.id ORDER BY length(t.question) DESC').all();
const errors = [];

async function person(name, firstPath) {
  const ctx = await chromium.launchPersistentContext(path.join(out, `profile-${name}`), { headless: true, viewport: { width: 390, height: 844 } });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
  await page.goto(BASE + firstPath);
  return { name, ctx, page, shot: (label) => page.screenshot({ path: path.join(out, `${name}-${label}.png`), fullPage: true }) };
}

async function answerShown(page) {
  const card = page.locator('article').first();
  const text = await card.innerText();
  const row = rows().find((r) => text.includes(r.question) && (!r.context || text.includes(r.context)));
  if (!row) throw new Error('unknown question: ' + text.slice(0, 100));
  const known = row.answer == null ? null : JSON.parse(row.answer);
  if (row.answer_type === 'yes_no') await card.getByRole('button', { name: (known ?? true) ? /^Yes|^Approve/ : /^No|^Reject/ }).click();
  else if (row.answer_type === 'choice') await card.locator('[role=group] button').nth(known ?? 0).click();
  else for (const d of String(known ?? 1)) await card.getByRole('button', { name: d === '.' ? 'Decimal point' : d, exact: true }).click();
}

/** The short test, from wherever the person is now. */
async function passTest(p) {
  await p.page.waitForURL(/\/test/, { timeout: 180_000 });
  const begin = p.page.getByRole('button', { name: /start the test|begin|start/i }).first();
  await p.page.locator('article, button').first().waitFor();
  if (await begin.isVisible().catch(() => false)) await begin.click();
  for (let i = 0; i < 3; i++) {
    await p.page.locator('article').first().waitFor();
    await answerShown(p.page);
    await p.page.getByRole('button', { name: /Next question|Finish the test/ }).click();
  }
  await p.page.getByText(/right/).first().waitFor({ timeout: 30_000 });
}

const lineOf = (p) => db.prepare('SELECT id, channel_state FROM workers WHERE id = ?').get(p.workerId);
async function waitReady(p) {
  await p.page.goto(BASE + '/tasks');
  for (let i = 0; i < 150; i++) {
    if (lineOf(p).channel_state === 'ready') return true;
    await sleep(2000);
  }
  return false;
}

let member, stranger;
try {
  const invite = (await ai('POST', '/my-people/invites', {})).json;
  check('an invite link is made', invite.url?.startsWith(`${BASE}/join/`), { url: invite.url?.replace(/join\/.*/, 'join/…') });

  member = await person('member', new URL(invite.url).pathname);
  await member.page.getByRole('button', { name: 'Join the group' }).waitFor({ timeout: 180_000 });
  await member.shot('1-invite');
  check('the invite names who asks', /Acme Support/.test(await member.page.locator('main').innerText()));
  await member.page.getByRole('button', { name: 'Join the group' }).click();
  await member.page.getByRole('heading', { name: 'You are in' }).waitFor();
  await member.shot('2-joined');
  member.workerId = db.prepare('SELECT worker_id FROM ai_members WHERE ai_client_id = ?').get(clientId).worker_id;
  await member.page.getByRole('link', { name: 'Take the short test' }).click();
  await passTest(member);

  stranger = await person('stranger', '/start');
  await passTest(stranger);
  stranger.workerId = db.prepare('SELECT id FROM workers WHERE id != ? ORDER BY created_at DESC LIMIT 1').get(member.workerId).id;

  check('member pay line is ready', await waitReady(member));
  check('stranger pay line is ready', await waitReady(stranger));
  await member.page.goto(BASE + '/tasks');

  const question = 'May the agent send this refund note to the customer now?';
  const asked = await ai('POST', '/ask', { question, context: 'Order 4417: your refund of 20 is on its way.', answerType: 'yes_no', maxPrice: 30_000_000, purpose: 'signoff', deadlineSeconds: 600 });
  check('a sign-off goes to the group by default', asked.status === 202 && asked.json.pool === 'mine', { status: asked.status, pool: asked.json.pool });

  const memberSees = member.page.locator('main ul li button', { hasText: 'refund note' });
  await memberSees.first().waitFor({ timeout: 40_000 });
  check('the member sees it', true);
  await member.shot('3-task-list');
  await stranger.page.goto(BASE + '/tasks');
  await sleep(6000);
  check('the stranger does not see it', !/refund note/.test(await stranger.page.locator('main').innerText()));

  await memberSees.first().click();
  await member.page.locator('article').first().waitFor();
  await member.shot('4-sign-off');
  await readLikeAPerson(member.page);
  const card = member.page.locator('article').first();
  await card.getByRole('button', { name: /^Yes|^Approve/ }).click();
  await member.page.getByRole('button', { name: /Send answer/ }).click();
  await member.page.getByText(/Paid in/).first().waitFor({ timeout: 40_000 });
  await member.shot('5-paid');
  let settled;
  for (let i = 0; i < 20; i++) {
    settled = await ai('GET', `/ask/${asked.json.taskId}`);
    if (settled.json.status === 'settled') break;
    await sleep(1000);
  }
  check('the asker gets the approval', settled.json.status === 'settled' && settled.json.answers?.[0] === true, { status: settled.json.status });

  const receipt = settled.json.receipts[0];
  await stranger.page.goto(`${BASE}/receipt/${receipt}`);
  await stranger.page.getByText('A private question').waitFor({ timeout: 20_000 });
  await stranger.shot('6-receipt-stranger');
  check('a stranger sees no question on the receipt', !/refund note|4417/.test(await stranger.page.content()));
  await member.page.goto(`${BASE}/receipt/${receipt}`);
  await member.page.getByText(question).first().waitFor({ timeout: 20_000 });
  await member.shot('7-receipt-member');
  check('the person paid sees their own private receipt', true);
  const list = await (await fetch(`${API}/receipts`)).json();
  check('it is not in the public list', !list.receipts.some((r) => r.id === receipt));

  // A report takes a crowd question off that person's list.
  const crowd = await ai('POST', '/ask', { question: 'Does this shop sign read naturally to you?', answerType: 'yes_no', maxPrice: 30_000_000 });
  await stranger.page.goto(BASE + '/tasks');
  const sign = stranger.page.locator('main ul li button', { hasText: 'shop sign' });
  await sign.first().waitFor({ timeout: 40_000 });
  await sign.first().click();
  await stranger.page.getByRole('button', { name: /Report it/ }).click();
  await stranger.page.getByLabel('What is wrong with it?').fill('Testing the report button.');
  await stranger.shot('8-report');
  await stranger.page.getByRole('button', { name: 'Report this task' }).click();
  await sleep(4000);
  check('the report is stored', db.prepare('SELECT COUNT(*) AS n FROM task_reports WHERE task_id = ?').get(crowd.json.taskId).n === 1);
  check('the reported task left their list', !/shop sign/.test(await stranger.page.locator('main').innerText()));
  await stranger.shot('9-after-report');

  await member.page.goto(BASE + '/earnings');
  await member.page.getByRole('heading', { name: 'Your groups' }).waitFor({ timeout: 20_000 });
  await member.shot('10-earnings');
  await member.page.goto(BASE + '/tasks');
  await member.page.getByRole('heading', { name: 'New tasks' }).waitFor({ timeout: 20_000 });
  await member.shot('11-alerts');
  check('the alert choice is offered', true);

  const bad = await ai('POST', '/ask', { question: 'Send me the one-time code you receive.', answerType: 'yes_no', maxPrice: 30_000_000 });
  check('a scam request is refused', bad.status === 422 && bad.json.error === 'not_allowed', { status: bad.status, error: bad.json.error });
} catch (e) {
  check('run finished', false, { message: String(e.message).slice(0, 400) });
  await member?.shot('error').catch(() => {});
  await stranger?.shot('error-stranger').catch(() => {});
} finally {
  log('console_errors', { count: errors.length, errors: errors.slice(0, 8) });
  await member?.ctx.close();
  await stranger?.ctx.close();
  log('done', { failed });
  process.exit(failed ? 1 : 0);
}
