// Earnings screen numbers (PRD feature 4): today, total and hourly pay from real completion times.
// Only settled ("paid") payments count, so the numbers always match the receipts.
import { UNITS_PER_COIN, type EarningsView } from '../contract.ts';
import { PAY, PAY_USD } from '../coin.ts';
import { config } from '../config.ts';
import { getDb, now } from '../db.ts';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
/** In per-hour figures a task counts as at least this long: a tap in half a second would read as hundreds of
 *  dollars an hour. */
export const MIN_WORK_MS_FOR_HOURLY = 5_000;
/** The moment the current day started, for a clock that is `offsetMs` ahead of UTC. Pure. */
export function startOfDay(atMs: number, offsetMs = 0): number {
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
  // "Today" is the person's own day: their page says how far its clock is from UTC (routes/money.ts).
  const offset = (getDb().prepare('SELECT utc_offset_min FROM workers WHERE id = ?').get(workerId) as { utc_offset_min: number } | undefined)?.utc_offset_min ?? 0;
  const r = getDb()
    .prepare(
      // A tip is money earned but not a task done: it adds to what was earned, not to the tasks or the time.
      `SELECT COALESCE(SUM(CASE WHEN t.kind != 'tip' THEN 1 ELSE 0 END), 0) AS n,
              COALESCE(SUM(p.amount), 0) AS total,
              COALESCE(SUM(CASE WHEN p.paid_at >= ? THEN p.amount ELSE 0 END), 0) AS today,
              COALESCE(SUM(CASE WHEN t.kind != 'tip' THEN a.duration_ms ELSE 0 END), 0) AS work_ms,
              COALESCE(SUM(CASE WHEN t.kind != 'tip' THEN MAX(a.duration_ms, ${MIN_WORK_MS_FOR_HOURLY}) ELSE 0 END), 0) AS counted_ms
       FROM payments p JOIN answers a ON a.id = p.answer_id JOIN tasks t ON t.id = p.task_id
       WHERE p.worker_id = ? AND p.state = 'paid' AND p.coin = ?`,
    )
    .get(startOfDay(atMs, offset * 60_000), workerId, PAY.id) as { n: number; total: number; today: number; work_ms: number; counted_ms: number };
  return {
    today: r.today,
    total: r.total,
    tasksPaid: r.n,
    workMs: r.work_ms,
    hourlyUsd: r.n > 0 ? hourlyUsd(r.total, r.counted_ms, PAY_USD) : null,
    hourlyAtDollarPricesUsd: r.n > 0 ? hourlyUsd(r.total, r.counted_ms, PAY.asDollarsPerCoin ?? null) : null,
    usdPerCoin: PAY_USD,
    minimumHourlyUsd: config.MINIMUM_HOURLY_USD,
  };
}
