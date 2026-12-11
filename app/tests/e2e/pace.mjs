// Answer at a person's pace. The engine refuses an answer that came faster than its task can be read (TOO_FAST in
// engine/src/contract.ts: a floor plus a little per character of the question and its context) and stops giving
// tasks to a wallet that keeps doing it. The numbers are read from contract.ts, so this never drifts from the rule.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const contract = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../engine/src/contract.ts'), 'utf8');
const rule = /export const TOO_FAST = \{([\s\S]*?)\}/.exec(contract)?.[1] ?? '';
const BASE_MS = Number(/baseMs:\s*(\d+)/.exec(rule)?.[1]);
const PER_CHAR_MS = Number(/perCharMs:\s*(\d+)/.exec(rule)?.[1]);
if (!Number.isFinite(BASE_MS) || !Number.isFinite(PER_CHAR_MS)) throw new Error('pace.mjs: TOO_FAST not found in contract.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The least time the engine allows for this text, plus a margin for the clocks. */
export const readPauseMs = (text) => BASE_MS + PER_CHAR_MS * [...text].length + 500;

/** Waits as long as a person needs to read the open task (its question and any context) before answering. */
export async function readLikeAPerson(page) {
  const card = page.locator('article').first();
  const question = await card.locator('h2').first().innerText().catch(() => '');
  const context = (await card.locator('p[dir=auto]').allInnerTexts().catch(() => [])).join('');
  await sleep(readPauseMs(question + context));
}
