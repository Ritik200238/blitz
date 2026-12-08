// How much more our hub can still pay a worker over their pay line.
// Fiber v0.10.1 cannot add money to an open channel (no splicing), so a pay line that is used up stays used
// up. Before that happens we stop offering work we could not pay for, and the worker is asked to cash out:
// the closed line's money goes to their address, and a fresh pay line opens by itself (flows/onboarding.ts).
//
// The hub's spendable side is local_balance (to_local_amount in fiber-lib; the 100 CKB reserve is kept
// apart from it) minus what is already in flight to the worker. reconcile.ts reads the hub's channels every
// 30 s and notes it here. Kept in memory: after a restart the room is unknown for one pass, and unknown
// never blocks anyone.
import { getDb } from '../db.ts';
import { PAY } from '../coin.ts';

/** A reading older than this is not trusted (the reconcile lane runs every 30 s). */
const FRESH_MS = 2 * 60_000;

const rooms = new Map<string, { room: number; at: number }>();

export function noteRoom(workerId: string, room: number, at: number): void {
  rooms.set(workerId, { room: Math.max(0, room), at });
}

export function resetRoomsForTests(): void {
  rooms.clear();
}

/** Money we already owe this worker that has not left yet: it will use the same room. */
function owedNotSent(workerId: string): number {
  const r = getDb()
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS n FROM payments
       WHERE worker_id = ? AND coin = ? AND (state IN ('awaiting_invoice', 'invoiced') OR (state = 'failed' AND payer = 'server'))`,
    )
    .get(workerId, PAY.id) as { n: number };
  return r.n;
}

/**
 * What is left on the worker's pay line for new work, after what we already owe them; null when unknown.
 * 'paying' rows are not counted here: the hub already moved them into its in-flight balance.
 */
export function spareRoom(workerId: string, at: number): number | null {
  const r = rooms.get(workerId);
  if (!r || at - r.at > FRESH_MS) return null;
  return Math.max(0, r.room - owedNotSent(workerId));
}
