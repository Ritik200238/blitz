// Cash out in a real browser, on testnet: reopen the wallet of the last worker-flow.mjs run (its browser
// profile holds the wallet), press Cash out on the Earnings screen, and check the transfer on the CKB chain.
// Usage (from app/, after worker-flow.mjs): node tests/e2e/cash-out.mjs [baseUrl]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE = process.argv[2] ?? 'http://localhost:3000';
const profile = fs.readdirSync(out).filter((d) => /^profile-\d+$/.test(d)).sort().at(-1);
if (!profile) throw new Error('run worker-flow.mjs first: it leaves a wallet that has earned something');
const t0 = Date.now();
const log = (event, data = {}) => console.log(JSON.stringify({ s: Math.round((Date.now() - t0) / 100) / 10, event, ...data }));

const ctx = await chromium.launchPersistentContext(path.join(out, profile), { headless: true, viewport: { width: 420, height: 900 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
const text = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ');
try {
  await page.goto(BASE + '/earnings');
  const open = page.getByRole('button', { name: 'Cash out', exact: true });
  await open.waitFor({ timeout: 180_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Cash out' && !b.disabled), null, { timeout: 120_000 });
  await open.click();
  log('confirm.shown');
  await page.getByRole('button', { name: /^Yes, cash out/ }).click();
  log('cash_out.started');
  await page.getByText(/^(Cashed out|Cash out sent|Cash out did not go through|Cash out is taking much longer)/).first().waitFor({ timeout: 240_000 });
  await page.screenshot({ path: path.join(out, 'cash-out.png'), fullPage: true });
  const result = await text();
  log('cash_out.screen', { text: result.slice(result.search(/Cashed out|Cash out sent|Cash out did not|Cash out is taking/)).slice(0, 260) });
  const link = await page.getByRole('link', { name: /See the transfer/ }).getAttribute('href').catch(() => null);
  const txHash = link?.split('/').pop() ?? null;
  if (!txHash) throw new Error('no transfer was shown');
  // Ask the chain itself, not our server.
  let status = null;
  for (let i = 0; i < 40 && status !== 'committed'; i++) {
    const res = await fetch('https://testnet.ckb.dev', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'get_transaction', params: [txHash] }),
    });
    status = (await res.json()).result?.tx_status?.status ?? null;
    if (status !== 'committed') await new Promise((r) => setTimeout(r, 5000));
  }
  log('chain', { txHash, status });
  if (status !== 'committed') process.exitCode = 1;
  // Then a new pay line must open by itself while the page is open (on 9 Dec a closed token pay line could not
  // get a new one: its CKB came back inside the token cell, which Fiber cannot use to join a line).
  const require = createRequire(path.join(repo, 'engine', 'package.json'));
  const db = new (require('better-sqlite3'))(path.join(repo, 'engine', 'data', 'blitz.sqlite'), { readonly: true });
  const me = db.prepare('SELECT id, channel_outpoint FROM workers WHERE is_demo = 0 AND pubkey = (SELECT pubkey FROM workers WHERE is_demo = 0 ORDER BY last_seen_at DESC LIMIT 1)').get();
  const oldLine = me.channel_outpoint;
  await page.goto(BASE + '/tasks');
  const t1 = Date.now();
  let reopened = false;
  while (Date.now() - t1 < 420_000 && !reopened) {
    const w = db.prepare('SELECT channel_state, channel_outpoint FROM workers WHERE id = ?').get(me.id);
    reopened = w.channel_state === 'ready' && w.channel_outpoint !== oldLine;
    if (!reopened) await new Promise((r) => setTimeout(r, 3000));
  }
  log('reopen', { ok: reopened, seconds: Math.round((Date.now() - t1) / 1000) });
  if (!reopened) process.exitCode = 1;
} catch (e) {
  log('error', { message: String(e.message).slice(0, 400) });
  await page.screenshot({ path: path.join(out, 'cash-out-error.png'), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await ctx.close();
}
