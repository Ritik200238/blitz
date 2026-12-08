// How numbers become words on screen. One place, so an amount looks the same on every screen.
// Rule: nothing here invents a number. Every input comes from the server or the wallet.

import { COINS, UNITS_PER_COIN, type AnswerType, type AnswerValue, type CoinId, type CoinInfo, type ConfigRes } from './contract';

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

// en-IN: the first workers are in India, and the numbers here are small enough that grouping never differs.
const coinFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const coinFmtFine = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });

/** Units -> "3" / "0.5" / "1,250" whole coins. Tiny amounts keep more decimals so they never show as 0. */
export function coins(units: number): string {
  const whole = units / UNITS_PER_COIN;
  if (whole !== 0 && Math.abs(whole) < 0.0001) return whole.toFixed(8).replace(/0+$/, '');
  if (whole !== 0 && Math.abs(whole) < 0.01) return coinFmtFine.format(whole);
  return coinFmt.format(whole);
}

/** "$0.03 in test dollars" / "3 practice coins" / "0.000003 test tokens (cWBTC)". */
export function coinsLabel(units: number, coin: CoinInfo = SCREEN_COIN): string {
  if (coin.usdPerCoin === 1) return `${usd(units / UNITS_PER_COIN)} in ${coin.words}`;
  return `${coins(units)} ${coin.words}${coin.id === 'cwbtc' ? ' (cWBTC)' : ''}`;
}

/**
 * An amount split for a big display: the number, the money's name, and its dollar value when it is not
 * already dollars. Dollar coins show "$0.03" + "test dollars"; others "0.3" + "practice coins" + "≈ $0.0003".
 */
export function amountParts(units: number, coin: CoinInfo, rate: number | null): { num: string; word: string; usdText: string | null } {
  if (coin.usdPerCoin === 1) return { num: usd(units / UNITS_PER_COIN), word: coin.words, usdText: null };
  // The rate on screen is for this site's coin; an old payment in another coin shows no dollar value.
  const r = coin.id === SCREEN_COIN.id ? rate : null;
  return { num: coins(units), word: coin.words, usdText: r === null ? null : usdOf(units, r) };
}

/** One plain sentence on what this money is, for under amounts. */
export function moneyNote(coin: CoinInfo = SCREEN_COIN): string {
  if (coin.usdPerCoin === 1) {
    return `Test dollars: ${coin.symbol}, a dollar coin on the CKB test network. They are not real money yet; the payment itself really happened.`;
  }
  if (coin.id === 'ckb') {
    return 'Practice coins: CKB on the test network. They are not real money; the dollar figure is what the same amount of real CKB is worth at the market price we show.';
  }
  return `Test tokens (${coin.symbol}) on the CKB test network, used only to try token payments. They are not real money.`;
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
