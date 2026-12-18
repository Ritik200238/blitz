// How numbers become words on screen. One place, so an amount looks the same on every screen.
// Rule: nothing here invents a number. Every input comes from the server or the wallet.

import { COINS, UNITS_PER_COIN, type AnswerType, type AnswerValue, type CoinId, type CoinInfo, type ConfigRes, formatWords, type AnswerFormat } from './contract';

/**
 * The coin this deployment pays in. Fixed at build time (NEXT_PUBLIC_PAY_COIN, written by ops/write-env.mjs
 * next to the server's PAY_COIN) so the server-rendered page and the browser show the same words.
 */
export const SCREEN_COIN: CoinInfo = COINS[(['ckb', 'rusd', 'cwbtc'] as const).find((c) => c === process.env.NEXT_PUBLIC_PAY_COIN) ?? 'ckb'];

/** US dollars per whole coin, or null when we cannot state one (never guessed). */
export function usdPerCoin(coin: CoinInfo, config: Pick<ConfigRes, 'usdPerCkb'> | null | undefined): number | null {
  if (coin.usdPerCoin !== null) return coin.usdPerCoin;
  return coin.id === 'ckb' && config ? config.usdPerCkb : null;
}

export const coinInfo = (id: CoinId | undefined): CoinInfo => (id ? COINS[id] : SCREEN_COIN);

// One fixed format everywhere (1,250.5), so the same amount never reads differently on two screens.
const coinFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const coinFmtFine = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

/** Units -> "3" / "0.5" / "1,250" as this coin is counted on screen. Tiny amounts keep more decimals so they never show as 0. */
export function coins(units: number, coin: CoinInfo = SCREEN_COIN): string {
  const whole = units / coin.screen.per;
  if (whole !== 0 && Math.abs(whole) < 0.0001) return whole.toFixed(8).replace(/0+$/, '');
  if (whole !== 0 && Math.abs(whole) < 0.01) return coinFmtFine.format(whole);
  return coinFmt.format(whole);
}

/** The money's name after a number: "points", or "point" for exactly one. */
export const unitWord = (units: number, coin: CoinInfo, word: string): string => (units === coin.screen.per ? word.replace(/s$/, '') : word);

/** A price in a few characters: "$0.03" / "0.3 CKB" / "300 points". */
export function priceWords(units: number, coin: CoinInfo = SCREEN_COIN): string {
  if (coin.usdPerCoin === 1) return usd(units / UNITS_PER_COIN);
  return `${coins(units, coin)} ${unitWord(units, coin, coin.screen.short)}`;
}

/** "$0.03 in test dollars" / "3 practice coins" / "300 test points". */
export function coinsLabel(units: number, coin: CoinInfo = SCREEN_COIN): string {
  if (coin.usdPerCoin === 1) return `${usd(units / UNITS_PER_COIN)} in ${coin.words}`;
  return `${coins(units, coin)} ${unitWord(units, coin, coin.words)}`;
}

/**
 * An amount split for a big display: the number, the money's name, and its dollar value when it is not
 * already dollars. Dollar coins show "$0.03" + "test dollars"; others "0.3" + "practice coins" + "≈ $0.0003".
 */
export function amountParts(units: number, coin: CoinInfo, rate: number | null): { num: string; word: string; usdText: string | null } {
  if (coin.usdPerCoin === 1) return { num: usd(units / UNITS_PER_COIN), word: coin.words, usdText: null };
  // The rate on screen is for this site's coin; an old payment in another coin shows no dollar value.
  const r = coin.id === SCREEN_COIN.id ? rate : null;
  return { num: coins(units, coin), word: unitWord(units, coin, coin.words), usdText: r === null ? null : usdOf(units, r) };
}

/** One plain sentence on what this money is, for under amounts. */
export function moneyNote(coin: CoinInfo = SCREEN_COIN): string {
  if (coin.usdPerCoin === 1) {
    return `Test dollars: ${coin.symbol}, a dollar coin on the CKB test network. They are not real money yet; the payment itself really happened.`;
  }
  if (coin.id === 'ckb') {
    return 'Test coins: CKB on the test network. They are not real money; the dollar figure is what the same amount of real CKB is worth at the market price we show.';
  }
  return `Test points: tiny amounts of a test token (${coin.symbol}) on the CKB test network; ${(UNITS_PER_COIN / coin.screen.per).toLocaleString('en-US')} points make one token. They are not real money; the payment itself really happened.`;
}

/** Dollars for an amount at a stated rate (dollars per whole coin). */
export function usdOf(units: number, rate: number): string {
  return usd((units / UNITS_PER_COIN) * rate);
}

export function usd(value: number): string {
  // Cents-and-below amounts are the whole point of the product, so sub-cent values keep a third decimal.
  const digits = value !== 0 && Math.abs(value) < 0.01 ? 3 : 2;
  return `$${value.toFixed(digits)}`;
}

/** Measured pay time: 412 -> "0.4 s", 60 -> "0.06 s", 1440 -> "1.4 s". */
export function seconds(ms: number): string {
  const s = ms / 1000;
  if (s < 0.095) return `${s.toFixed(2)} s`; // 0.095 and up reads 0.1 s, never 0.10 s
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 90) return `${Math.round(s)} s`;
  return workTime(ms); // "3 min 47 s" reads at a glance; "227 s" does not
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
  text: 'Write a few lines',
};

const FORMAT_LABEL: Record<AnswerFormat, string> = { rating: 'Star rating', multi: 'Pick several', rank: 'Put in order', tap: 'Tap the picture' };

/** What kind of answer a task wants, for lists and the task screen. */
export function taskKindLabel(t: { answerType: AnswerType; format?: AnswerFormat | null; glance?: boolean; purpose?: string | null }): string {
  if (t.purpose === 'signoff') return 'Approve or not';
  if (t.glance) return '5-second test';
  return t.format ? FORMAT_LABEL[t.format] : ANSWER_TYPE_LABEL[t.answerType];
}

/** The answer in words, for receipts: true -> "Yes", 2 -> the option text, 14 -> "14". */
export function answerText(value: AnswerValue | string | null, type: AnswerType, options: string[] | null, format?: AnswerFormat | null): string {
  if (value === null) return 'No answer';
  if (format) return formatWords(format, value, options) ?? 'An answer';
  if (type === 'text') return typeof value === 'string' && value !== '' ? value : 'Written work';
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
