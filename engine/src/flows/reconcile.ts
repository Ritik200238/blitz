// Checks our books against the money that really moved, using the one place that sees every payment to a
// worker: our hub's side of their pay line. Every payment to a worker, from our server or from an AI, is the
// last hop hub -> worker, so the worker's side of that pay line (remote_balance, reserve not included) grows
// by exactly the amount of each payment that settled. Since the line became ready it must equal the sum of
// the payments we marked paid. (Measured 8 Dec 2026 on three live pay lines: equal to the shannon.)
//
// This closes the gap an AI's proof leaves: a proof only shows someone holds the key, and the worker's own
// wallet always does. A "paid" with no money behind it shows up here as recorded > delivered.
// The opposite, delivered > recorded, is real pay we never wrote down (an AI paid and never sent its proof).
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getHub, type FiberChannel } from '../fiber/hub.ts';
import { isChannelReady } from '../util.ts';
import { noteRoom } from './payline-room.ts';
import { PAY } from '../coin.ts';

interface ReadyLine { id: string; channel_outpoint: string; channel_ready_at: number }

/** A difference must be seen this many passes in a row: a payment can settle between our two reads. */
const PASSES_BEFORE_FLAG = 3;

/** workerId -> the difference seen last pass and how many passes in a row; also what was flagged already. */
const seen = new Map<string, { key: string; passes: number; flagged: string | null }>();

export function resetReconcileForTests(): void {
  seen.clear();
}

function recordedSince(workerId: string, since: number): number {
  const r = getDb()
    .prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE worker_id = ? AND state = 'paid' AND paid_at >= ? AND coin = ?")
    .get(workerId, since, PAY.id) as { total: number };
  return r.total;
}

/** A line with a payment in flight cannot be compared: its balances are between two states. */
const settledOnly = (ch: FiberChannel) => BigInt(ch.offered_tlc_balance) === 0n && BigInt(ch.received_tlc_balance) === 0n;

/** One pass: compare every ready pay line. */
export async function reconcileStep(): Promise<void> {
  const lines = getDb()
    .prepare("SELECT id, channel_outpoint, channel_ready_at FROM workers WHERE channel_state = 'ready' AND channel_outpoint IS NOT NULL AND channel_ready_at IS NOT NULL")
    .all() as ReadyLine[];
  if (lines.length === 0) return;
  const channels = await getHub().listChannels();
  const byOutpoint = new Map(channels.filter((c) => c.channel_outpoint).map((c) => [c.channel_outpoint!.toLowerCase(), c]));

  for (const w of lines) {
    const ch = byOutpoint.get(w.channel_outpoint.toLowerCase());
    if (!ch || !isChannelReady(ch.state.state_name)) continue;
    // What the hub can still send on this line (flows/payline-room.ts), in flight or not.
    noteRoom(w.id, Number(BigInt(ch.local_balance) - BigInt(ch.offered_tlc_balance)), now());
    if (!settledOnly(ch)) continue;
    const delivered = Number(BigInt(ch.remote_balance));
    const recorded = recordedSince(w.id, w.channel_ready_at);
    const diff = delivered - recorded;
    const key = `${w.channel_outpoint}:${diff}`;
    const prev = seen.get(w.id);
    if (diff === 0) {
      if (prev) seen.delete(w.id);
      continue;
    }
    const passes = prev?.key === key ? prev.passes + 1 : 1;
    const flagged = prev?.flagged ?? null;
    seen.set(w.id, { key, passes, flagged });
    if (passes < PASSES_BEFORE_FLAG || flagged === key) continue;

    // payment.flag puts the worker on the admin's "needs a look" list with this reason.
    const reason =
      diff < 0
        ? `Recorded as paid but never delivered: ${-diff} shannons more on our books than in the pay line.`
        : `Delivered but not on our books: the pay line holds ${diff} shannons more than we recorded.`;
    logEvent('payment.flag', { workerId: w.id }, { reason, delivered, recorded, outpoint: w.channel_outpoint, check: 'pay line balance' });
    seen.set(w.id, { key, passes, flagged: key });
  }
}
