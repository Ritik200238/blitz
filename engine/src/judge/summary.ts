// The numbers at the top of the Inside view. Database only, read-only (ro-db.ts).
import type { InsideSummaryRes, SummaryWindow } from './judge-api.ts';
import { roAll, roGet } from './ro-db.ts';

const DAY_MS = 86_400_000;
/** The worker's page reports in every ~2 s. Seen in the last 15 s = the page is open right now. */
const ONLINE_WINDOW_MS = 15_000;

/** Middle value of a sorted list (mean of the two middle values when the count is even). */
export function median(sorted: number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  return n % 2 === 1 ? sorted[(n - 1) / 2] : Math.round((sorted[n / 2 - 1] + sorted[n / 2]) / 2);
}

/** 95th percentile by the nearest-rank rule: the smallest value that at least 95% of the values do not exceed. */
export function p95(sorted: number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  return sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)];
}

function windowSince(since: number): SummaryWindow {
  const workers = roGet<{ n: number }>('SELECT COUNT(*) AS n FROM workers WHERE created_at >= ?', since)!;
  // Test questions are practice, not work: they are not counted as answered tasks.
  const answered = roGet<{ n: number }>(
    `SELECT COUNT(*) AS n FROM answers a JOIN tasks t ON t.id = a.task_id
     WHERE a.value IS NOT NULL AND a.submitted_at >= ? AND t.kind NOT IN ('test', 'tip')`,
    since,
  )!;
  const paid = roGet<{ n: number; total: number; fees: number; by_server: number; by_ai: number }>(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(amount), 0) AS total,
            COALESCE(SUM(fee), 0) AS fees,
            COALESCE(SUM(CASE WHEN payer = 'ai' THEN 0 ELSE 1 END), 0) AS by_server,
            COALESCE(SUM(CASE WHEN payer = 'ai' THEN 1 ELSE 0 END), 0) AS by_ai
     FROM payments WHERE state = 'paid' AND COALESCE(paid_at, 0) >= ?`,
    since,
  )!;
  const times = roAll<{ pay_ms: number }>(
    `SELECT pay_ms FROM payments WHERE state = 'paid' AND pay_ms IS NOT NULL AND COALESCE(paid_at, 0) >= ? ORDER BY pay_ms`,
    since,
  ).map((r) => r.pay_ms);
  return {
    newWorkers: workers.n,
    tasksAnswered: answered.n,
    paymentsPaid: paid.n,
    totalPaid: paid.total,
    totalFees: paid.fees,
    paidByServer: paid.by_server,
    paidByAi: paid.by_ai,
    medianPayMs: median(times),
    p95PayMs: p95(times),
  };
}

export function insideSummary(nowMs: number): InsideSummaryRes {
  const w = roGet<{ total: number; demo: number; judges: number; online: number; ready: number; blocked: number }>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(is_demo), 0) AS demo,
            COALESCE(SUM(CASE WHEN judge_code IS NOT NULL THEN 1 ELSE 0 END), 0) AS judges,
            COALESCE(SUM(CASE WHEN COALESCE(last_seen_at, 0) >= ? THEN 1 ELSE 0 END), 0) AS online,
            COALESCE(SUM(CASE WHEN channel_state = 'ready' THEN 1 ELSE 0 END), 0) AS ready,
            COALESCE(SUM(blocked), 0) AS blocked
     FROM workers`,
    nowMs - ONLINE_WINDOW_MS,
  )!;
  // "Open" counts hidden checks too (a worker sees them as normal tasks); the split is never shown here.
  const t = roGet<{ open: number; ai: number }>(
    `SELECT COALESCE(SUM(CASE WHEN state = 'open' AND kind != 'test' THEN 1 ELSE 0 END), 0) AS open,
            COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai
     FROM tasks`,
  )!;
  const p = roGet<{ waiting: number; failed: number }>(
    `SELECT COALESCE(SUM(CASE WHEN state IN ('awaiting_channel', 'awaiting_invoice', 'invoiced', 'paying') THEN 1 ELSE 0 END), 0) AS waiting,
            COALESCE(SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END), 0) AS failed
     FROM payments`,
  )!;
  const paused = roGet<{ value: string }>("SELECT value FROM settings WHERE key = 'paused'")?.value === '1';
  return {
    generatedAt: nowMs,
    paused,
    workers: { total: w.total, demo: w.demo, judges: w.judges, onlineNow: w.online, payLinesReady: w.ready, blocked: w.blocked },
    tasks: { open: t.open, askedByAi: t.ai },
    payments: { waiting: p.waiting, failed: p.failed },
    allTime: windowSince(0),
    last24h: windowSince(nowMs - DAY_MS),
  };
}
