// Small helpers shared by the judge, Inside view and admin pages. Self-contained on purpose:
// these three pages do not use the worker's session or wallet code.
import { ADMIN_PASSWORD_STORAGE_KEY, JUDGE_CODE_HEADER, JUDGE_CODE_STORAGE_KEY } from './judge-api';
import { COINS, type CoinInfo } from '@/lib/contract';
import { SCREEN_COIN } from '@/lib/format';

export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Who is asking: a judge (code) or an admin (password). Sent as headers, never in the address. */
export interface Access { judgeCode?: string | null; adminPassword?: string | null }

export async function api<T>(path: string, access: Access = {}, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (access.judgeCode) headers[JUDGE_CODE_HEADER] = access.judgeCode;
  if (access.adminPassword) headers.authorization = `Bearer ${access.adminPassword}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), cache: 'no-store' });
  } catch {
    throw new ApiFailure(0, 'offline', 'Could not reach our server. Check your connection and try again.');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const e = (json ?? {}) as { error?: string; message?: string };
    throw new ApiFailure(res.status, e.error ?? 'error', e.message ?? 'Something went wrong on our side. Please try again.');
  }
  return json as T;
}

// Storage can be switched off in a browser; the pages still work for the visit.
export const readJudgeCode = (): string | null => {
  try { return window.localStorage.getItem(JUDGE_CODE_STORAGE_KEY); } catch { return null; }
};
export const saveJudgeCode = (code: string): void => {
  try { window.localStorage.setItem(JUDGE_CODE_STORAGE_KEY, code); } catch { /* kept for this visit only */ }
};
export const readAdminPassword = (): string | null => {
  try { return window.sessionStorage.getItem(ADMIN_PASSWORD_STORAGE_KEY); } catch { return null; }
};
export const saveAdminPassword = (password: string | null): void => {
  try {
    if (password) window.sessionStorage.setItem(ADMIN_PASSWORD_STORAGE_KEY, password);
    else window.sessionStorage.removeItem(ADMIN_PASSWORD_STORAGE_KEY);
  } catch { /* kept for this visit only */ }
};

const SHANNONS = 100_000_000;
/**
 * A pay amount: "$0.04 RUSD" for a dollar coin, else "0.4 CKB". Amounts in these views are in the pay coin,
 * except CKB on a wallet's address (ckb() for that). `coinId` names another coin, e.g. an old pay line's.
 */
export function pay(units: number | null | undefined, coinId?: string | null): string {
  const coin: CoinInfo = coinId && coinId in COINS ? COINS[coinId as keyof typeof COINS] : SCREEN_COIN;
  if (units == null) return 'not known';
  if (coin.id === 'ckb') return ckb(units);
  const n = units / coin.screen.per;
  if (coin.usdPerCoin === 1) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 0.01 ? 4 : 2 })} ${coin.symbol}`;
  return `${n.toLocaleString('en-US', { maximumFractionDigits: 8 })} ${coin.screen.short}`;
}

/** "3 CKB", "163 CKB", "0.045 CKB". Up to 3 decimals, no trailing zeros. */
export function ckb(shannons: number | null | undefined): string {
  if (shannons == null) return 'not known';
  const n = shannons / SHANNONS;
  return `${n.toLocaleString('en-US', { maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 })} CKB`;
}
/** "0.42 s" under a minute, else "1 min 5 s". */
export function seconds(ms: number | null | undefined): string {
  if (ms == null) return 'no data yet';
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function dayAndClock(at: number): string {
  return new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export const ANSWER_TYPE_WORDS: Record<string, string> = { yes_no: 'yes / no', choice: 'pick one', number: 'a number' };

// Shared looks, so the three pages match the rest of the app (colours come from globals.css).
export const CARD = 'rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]';
export const BTN = 'inline-flex h-11 items-center justify-center rounded-control border-2 border-ink px-5 text-sm font-bold shadow-[3px_3px_0_var(--ink)] transition-[transform,box-shadow,background-color] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none disabled:opacity-50 disabled:pointer-events-none';
export const BTN_PRIMARY = `${BTN} bg-brand text-on-brand hover:bg-brand-deep`;
export const BTN_SECOND = `${BTN} bg-card text-ink hover:bg-sun`;
export const BTN_DANGER = `${BTN} border-bad! bg-card text-bad shadow-[3px_3px_0_var(--bad)] hover:bg-bad-soft`;
export const INPUT = 'h-11 w-full rounded-control border-2 border-ink bg-card px-3 text-base text-ink placeholder:text-ink-3';
/** The judge code box. A whole code (24 letters) did not fit on a 320 px wide phone (iPhone SE: 250 px of
 *  text in a 232 px box), so narrow screens get tighter letters and padding. The text stays 16 px: iPhones
 *  zoom the page into any text box with smaller text. */
export const CODE_INPUT = `${INPUT} font-mono uppercase max-[359px]:px-2 max-[359px]:tracking-tighter`;
export const LABEL = 'mb-1 block text-sm font-medium text-ink-2';
export const PILL = 'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold';
