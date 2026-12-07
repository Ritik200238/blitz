// How numbers become words on screen. One place, so an amount looks the same on every screen.
// Rule: nothing here invents a number. Every input comes from the server or the wallet.

import { SHANNONS_PER_CKB, type AnswerType, type AnswerValue } from './contract';

// en-IN: the first workers are in India, and the numbers here are small enough that grouping never differs.
const coinFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const coinFmtFine = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });

/** Shannons -> "3" / "0.5" / "1,250". Tiny amounts keep up to 4 decimals so they never show as 0. */
export function coins(shannons: number): string {
  const ckb = shannons / SHANNONS_PER_CKB;
  if (ckb !== 0 && Math.abs(ckb) < 0.01) return coinFmtFine.format(ckb);
  return coinFmt.format(ckb);
}

/** "3 practice coins" / "1 practice coin". */
export function coinsLabel(shannons: number): string {
  return `${coins(shannons)} practice ${shannons === SHANNONS_PER_CKB ? 'coin' : 'coins'}`;
}

/** Demo dollars for an amount. Practice money has no real price, so callers must show the "demo" label. */
export function demoUsd(shannons: number, usdPerCkb: number): string {
  return usd((shannons / SHANNONS_PER_CKB) * usdPerCkb);
}

export function usd(value: number): string {
  // Cents-and-below amounts are the whole point of the product, so sub-cent values keep a third decimal.
  const digits = value !== 0 && Math.abs(value) < 0.01 ? 3 : 2;
  return `$${value.toFixed(digits)}`;
}

/** Measured pay time: 412 -> "0.4 s", 60 -> "0.06 s", 1440 -> "1.4 s". */
export function seconds(ms: number): string {
  const s = ms / 1000;
  if (s < 0.1) return `${s.toFixed(2)} s`;
  if (s < 10) return `${s.toFixed(1)} s`;
  return `${Math.round(s)} s`;
}

/** Time worked: 252000 -> "4 min 12 s". */
export function workTime(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s ? `${m} min ${s} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export const ANSWER_TYPE_LABEL: Record<AnswerType, string> = {
  yes_no: 'Yes or no',
  choice: 'Pick one',
  number: 'A number',
};

/** The answer in words, for receipts: true -> "Yes", 2 -> the option text, 14 -> "14". */
export function answerText(value: AnswerValue | null, type: AnswerType, options: string[] | null): string {
  if (value === null) return 'No answer';
  if (type === 'yes_no') return value === true ? 'Yes' : 'No';
  if (type === 'choice') {
    const picked = typeof value === 'number' ? options?.[value] : undefined;
    return picked ?? `Option ${Number(value) + 1}`;
  }
  return coinFmtFine.format(Number(value));
}

/** Long ids are for machines. People get the two ends. */
export function shortId(id: string, head = 6, tail = 4): string {
  return id.length <= head + tail + 1 ? id : `${id.slice(0, head)}…${id.slice(-tail)}`;
}
