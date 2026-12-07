// Helpers for the wallet tests (real Chromium, real wallet node in the page).
// Everything the tests write (browser profiles, logs, the faucet marker) goes under
// app/tests/wallet/test-results/, which git ignores. A browser profile holds a test wallet's keys.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '..', '..', '..');
export const outDir = path.join(here, 'test-results');
fs.mkdirSync(outDir, { recursive: true });

export const BASE = process.env.WALLET_BASE_URL || 'http://localhost:3011';
export const CKB = 100_000_000;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const hex = (n) => `0x${BigInt(n).toString(16)}`;
export const pubEq = (a, b) => String(a).replace(/^0x/, '').toLowerCase() === String(b).replace(/^0x/, '').toLowerCase();

let logFile = path.join(outDir, 'events.jsonl');
export function useLog(name) {
  logFile = path.join(outDir, `${name}.jsonl`);
}
/** One JSON line per fact, to the console and to a file. */
export function rec(event, data = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...data });
  fs.appendFileSync(logFile, line + '\n');
  console.log(line);
}

const results = [];
/** Records one pass/fail line and remembers it for the summary. */
export function check(name, ok, data = {}) {
  results.push({ name, ok: Boolean(ok) });
  rec('check', { name, ok: Boolean(ok), ...data });
  return Boolean(ok);
}
export function summary(label) {
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  rec('summary', { test: label, passed: results.length - failed.length, failed: failed.length, failedNames: failed });
  return failed.length === 0;
}

/**
 * Real Chromium with its own profile folder. `fresh: true` wipes the folder first (a brand-new browser).
 * HEADED=1 shows the window.
 */
export async function openBrowser(profileName, { fresh = false } = {}) {
  const dir = path.join(outDir, `profile-${profileName}`);
  if (fresh) fs.rmSync(dir, { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(dir, {
    channel: 'chromium',
    headless: process.env.HEADED !== '1',
    viewport: { width: 1100, height: 900 },
  });
  const pid = context.browser()?.process?.()?.pid ?? null;
  rec('browser.open', { profile: profileName, fresh, headless: process.env.HEADED !== '1', version: context.browser()?.version() ?? null, pid });
  return context;
}

/** Collects the page's warnings and errors so a failing test can show them. */
export function watchConsole(page, bucket) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') bucket.push(`${msg.type()}: ${msg.text().slice(0, 300)}`);
  });
  page.on('pageerror', (error) => bucket.push(`pageerror: ${String(error.message).slice(0, 300)}`));
}

export const walletState = (page) => page.evaluate(() => window.__blitzWallet?.getState() ?? null);
export const walletDebug = (page) => page.evaluate(() => window.__blitzWalletDebug?.() ?? null);

/** Waits until the wallet's state passes `test` (a function source run in the page). Returns the state. */
export async function waitState(page, test, timeoutMs = 120_000) {
  const handle = await page.waitForFunction(
    (src) => {
      const s = window.__blitzWallet?.getState();
      // eslint-disable-next-line no-new-func
      return s && new Function('s', `return (${src})(s)`)(s) ? s : false;
    },
    test.toString(),
    { timeout: timeoutMs, polling: 100 },
  );
  return handle.jsonValue();
}

/** Calls a wallet method in the page. Errors come back as { __error, code }. */
export async function walletCall(page, method, arg) {
  return page.evaluate(
    async ({ method, arg }) => {
      try {
        return (await window.__blitzWallet[method](arg)) ?? null;
      } catch (e) {
        return { __error: String(e?.message ?? e).slice(0, 600), code: e?.code ?? null };
      }
    },
    { method, arg },
  );
}

/** Checks a login signature the way our server will: compact secp256k1 over sha256("blitz-login:" + nonce). */
export function loginSignatureIsValid(signatureHex, nonce, pubkeyHex) {
  try {
    // Same call and options as engine/src/accounts/signature.ts: the 32 bytes are the digest, not hashed again.
    return secp256k1.verify(Buffer.from(signatureHex, 'hex'), sha256(new TextEncoder().encode(`blitz-login:${nonce}`)), Buffer.from(pubkeyHex, 'hex'), { prehash: false, lowS: false, format: 'compact' });
  } catch {
    return false;
  }
}

// ---- our server's wallet (the hub), called from Node like the engine does ----

export function readNodesState() {
  const file = path.join(repoRoot, 'ops', 'nodes', 'state.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export async function rpc(url, method, params = []) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error).slice(0, 500)}`);
  return body.result;
}

export async function onchainCkb(ckbRpcUrl, lockScript) {
  const r = await rpc(ckbRpcUrl, 'get_cells_capacity', [{ script: lockScript, script_type: 'lock' }]).catch(() => null);
  return r ? Number(BigInt(r.capacity)) / CKB : 0;
}

/** One faucet claim per address, ever: a marker file stops a second claim on re-runs. */
export async function faucetOnce(address) {
  const marker = path.join(outDir, `faucet-${address}.json`);
  if (fs.existsSync(marker)) return { skipped: true, ...JSON.parse(fs.readFileSync(marker, 'utf8')) };
  const res = await fetch('https://faucet-api.nervos.org/claim_events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claim_event: { address_hash: address, amount: '10000' } }),
  });
  const out = { at: new Date().toISOString(), http: res.status, body: (await res.text()).slice(0, 600) };
  fs.writeFileSync(marker, JSON.stringify(out, null, 2));
  return out;
}

/** Unlocks an answer the way a payer does: AES-256-GCM, key = the payment secret the payment revealed. */
export function unlock(ciphertextHex, ivHex, keyHex) {
  const bytes = (h) => Buffer.from(h.replace(/^0x/, ''), 'hex');
  const data = bytes(ciphertextHex);
  const d = crypto.createDecipheriv('aes-256-gcm', bytes(keyHex), bytes(ivHex));
  d.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString('utf8');
}
export const sha256Hex = (hexIn) => '0x' + crypto.createHash('sha256').update(Buffer.from(hexIn.replace(/^0x/, ''), 'hex')).digest('hex');
