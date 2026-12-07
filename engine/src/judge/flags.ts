// Admin: workers who need a look. That is anyone the checks blocked, and anyone with a 'payment.flag' event
// (written by the money part when a payment looks wrong). Also block and unblock by hand.
import { getDb } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { addressLink, compact, shortId } from './explorer.ts';
import type { AdminFlagEvent, AdminFlaggedWorker } from './judge-api.ts';

export const REASON_MAX = 200;

interface FlagEventRow { worker_id: string; at: number; payment_id: string | null; data: string | null }

/** The reason out of a flag event's data. The events table holds no secrets (rule 4), and only admins see this. */
function flagReason(raw: string | null): string {
  if (!raw) return 'No reason was written down.';
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data === 'string') return data.slice(0, REASON_MAX);
    if (typeof data === 'object' && data !== null) {
      const d = data as Record<string, unknown>;
      const reason = d.reason ?? d.message ?? d.error;
      if (typeof reason === 'string' && reason) return reason.slice(0, REASON_MAX);
    }
  } catch {
    /* fall through: show the raw text */
  }
  return raw.slice(0, REASON_MAX);
}

function toFlagged(w: WorkerRow, flags: AdminFlagEvent[]): AdminFlaggedWorker {
  const paid = getDb()
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM payments WHERE worker_id = ? AND state = 'paid'")
    .get(w.id) as { n: number; total: number };
  return {
    id: w.id,
    walletId: w.pubkey,
    shortId: shortId(w.pubkey),
    address: w.address,
    isDemo: w.is_demo === 1,
    isJudge: w.judge_code != null,
    blocked: w.blocked === 1,
    blockedReason: w.blocked_reason,
    hiddenChecks: { seen: w.golden_seen, correct: w.golden_correct, percent: w.golden_seen > 0 ? Math.round((w.golden_correct / w.golden_seen) * 100) : null },
    paidCount: paid.n,
    paidTotal: paid.total,
    flags,
    createdAt: w.created_at,
    lastSeenAt: w.last_seen_at,
    links: compact([addressLink(w.address, "Worker's wallet on the chain")]),
  };
}

function flagsByWorker(workerId?: string): Map<string, AdminFlagEvent[]> {
  const rows = (workerId
    ? getDb().prepare("SELECT worker_id, at, payment_id, data FROM events WHERE type = 'payment.flag' AND worker_id = ? ORDER BY id DESC LIMIT 50").all(workerId)
    : getDb().prepare("SELECT worker_id, at, payment_id, data FROM events WHERE type = 'payment.flag' AND worker_id IS NOT NULL ORDER BY id DESC LIMIT 1000").all()) as FlagEventRow[];
  const map = new Map<string, AdminFlagEvent[]>();
  for (const r of rows) {
    const list = map.get(r.worker_id) ?? [];
    list.push({ at: r.at, reason: flagReason(r.data), paymentId: r.payment_id });
    map.set(r.worker_id, list);
  }
  return map;
}

export function listFlagged(): AdminFlaggedWorker[] {
  const flags = flagsByWorker();
  const workers = getDb()
    .prepare(
      `SELECT * FROM workers
       WHERE blocked = 1 OR id IN (SELECT worker_id FROM events WHERE type = 'payment.flag' AND worker_id IS NOT NULL)
       ORDER BY blocked DESC, COALESCE(last_seen_at, created_at) DESC`,
    )
    .all() as WorkerRow[];
  return workers.map((w) => toFlagged(w, flags.get(w.id) ?? []));
}

export function countFlagged(): number {
  return (getDb()
    .prepare("SELECT COUNT(*) AS n FROM workers WHERE blocked = 1 OR id IN (SELECT worker_id FROM events WHERE type = 'payment.flag' AND worker_id IS NOT NULL)")
    .get() as { n: number }).n;
}

function workerOr404(id: string): WorkerRow {
  const w = getDb().prepare('SELECT * FROM workers WHERE id = ?').get(id) as WorkerRow | undefined;
  return w ?? fail(404, 'no_worker', 'No such worker.');
}
const flaggedView = (id: string) => toFlagged(workerOr404(id), flagsByWorker(id).get(id) ?? []);

export function blockWorker(id: string, reason: unknown): AdminFlaggedWorker {
  const w = workerOr404(id);
  if (typeof reason !== 'string' || !reason.trim()) return fail(422, 'bad_reason', 'Write why this worker is blocked.');
  const clean = reason.trim().replace(/\s+/g, ' ').slice(0, REASON_MAX);
  getDb().prepare('UPDATE workers SET blocked = 1, blocked_reason = ? WHERE id = ?').run(clean, w.id);
  logEvent('admin.worker_blocked', { workerId: w.id }, { reason: clean });
  return flaggedView(w.id);
}

/**
 * Lets a worker work again. With freshStart (the default) the hidden-check counters go back to zero:
 * without that, a worker blocked for being under 75% would be blocked again by the very next hidden check.
 */
export function unblockWorker(id: string, freshStart: boolean): AdminFlaggedWorker {
  const w = workerOr404(id);
  if (w.blocked !== 1) return fail(409, 'not_blocked', 'This worker is not blocked.');
  const db = getDb();
  if (freshStart) db.prepare('UPDATE workers SET blocked = 0, blocked_reason = NULL, golden_seen = 0, golden_correct = 0 WHERE id = ?').run(w.id);
  else db.prepare('UPDATE workers SET blocked = 0, blocked_reason = NULL WHERE id = ?').run(w.id);
  logEvent('admin.worker_unblocked', { workerId: w.id }, { freshStart });
  return flaggedView(w.id);
}
