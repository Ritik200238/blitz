// Earnings screen numbers (PRD feature 4): today, total and hourly pay from real completion times.
// Only settled ("paid") payments count, so the numbers always match the receipts.
import { UNITS_PER_COIN, type EarningsView } from '../contract.ts';
import { PAY, PAY_USD } from '../coin.ts';
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
/**
 * "Today" needs a day boundary, and the server cannot see the worker's clock.
 * We use India time (UTC+5:30, no daylight saving) because that is where the first workers are.
 */
export const EARNINGS_DAY_OFFSET_MS = 330 * 60_000;

/** The moment the current day started, for a clock that is `offsetMs` ahead of UTC. Pure. */
export function startOfDay(atMs: number, offsetMs: number = EARNINGS_DAY_OFFSET_MS): number {
  return Math.floor((atMs + offsetMs) / MS_PER_DAY) * MS_PER_DAY - offsetMs;
}

/**
 * Hourly pay in US dollars: (earned coins x dollars per coin) / hours actually worked. Pure.
 * null when nothing is paid yet, no time was recorded (dividing by zero would show a silly number), or the
 * coin has no dollar value.
 */
export function hourlyUsd(totalUnits: number, workMs: number, usdPerCoin: number | null): number | null {
  if (totalUnits <= 0 || workMs <= 0 || usdPerCoin === null) return null;
  const usd = (totalUnits / UNITS_PER_COIN) * usdPerCoin;
  return Math.round((usd / (workMs / MS_PER_HOUR)) * 100) / 100;
}

export function earningsFor(workerId: string, atMs: number = now()): EarningsView {
  const r = getDb()
    .prepare(
      `SELECT COUNT(*) AS n,
              COALESCE(SUM(p.amount), 0) AS total,
              COALESCE(SUM(CASE WHEN p.paid_at >= ? THEN p.amount ELSE 0 END), 0) AS today,
              COALESCE(SUM(a.duration_ms), 0) AS work_ms
       FROM payments p JOIN answers a ON a.id = p.answer_id
       WHERE p.worker_id = ? AND p.state = 'paid' AND p.coin = ?`,
    )
    .get(startOfDay(atMs), workerId, PAY.id) as { n: number; total: number; today: number; work_ms: number };
  return {
    today: r.today,
    total: r.total,
    tasksPaid: r.n,
    workMs: r.work_ms,
    hourlyUsd: r.n > 0 ? hourlyUsd(r.total, r.work_ms, PAY_USD) : null,
    usdPerCoin: PAY_USD,
    minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
  };
}
