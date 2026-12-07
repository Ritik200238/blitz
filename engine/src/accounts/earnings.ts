// Earnings screen numbers (PRD feature 4): today, total and hourly pay from real completion times.
// Only settled ("paid") payments count, so the numbers always match the receipts.
import { SHANNONS_PER_CKB, type EarningsView } from '../contract.ts';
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
 * Hourly pay in practice-money USD: (earned CKB x demo rate) / hours actually worked. Pure.
 * null when nothing is paid yet or no time was recorded (dividing by zero would show a silly number).
 */
export function hourlyUsd(totalShannons: number, workMs: number, usdPerCkb: number): number | null {
  if (totalShannons <= 0 || workMs <= 0) return null;
  const usd = (totalShannons / SHANNONS_PER_CKB) * usdPerCkb;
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
       WHERE p.worker_id = ? AND p.state = 'paid'`,
    )
    .get(startOfDay(atMs), workerId) as { n: number; total: number; today: number; work_ms: number };
  return {
    today: r.today,
    total: r.total,
    tasksPaid: r.n,
    workMs: r.work_ms,
    hourlyUsd: r.n > 0 ? hourlyUsd(r.total, r.work_ms, config.DEMO_USD_PER_CKB) : null,
    demoUsdPerCkb: config.DEMO_USD_PER_CKB,
    minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
  };
}
