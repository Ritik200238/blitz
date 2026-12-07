// Mixing hidden checks into a worker's task list (PRD feature 12). Pure: same inputs, same list.
//
// Three things matter here:
//  1. About 1 task in HIDDEN_CHECK_EVERY is a hidden check.
//  2. The list is stable per worker: polling again must not reshuffle it, or the checks would
//     visibly jump around (and give themselves away).
//  3. A worker who always takes the top task must still meet hidden checks. So tasks never change
//     their order relative to each other (every task has a fixed per-worker place), and when a
//     worker has gone a full round without a check, the next check moves to the top.
import { createHash } from 'node:crypto';
import { HIDDEN_CHECK_EVERY } from '../contract.ts';

export interface Mixable {
  id: string;
  kind: string; // 'ai' | 'platform' | 'golden'
  created_at: number;
}

/** A fixed pseudo-random place in [0, 1) for one (worker, task, purpose). Not secret, only stable. */
export function stablePlace(workerId: string, taskId: string, purpose: string): number {
  const h = createHash('sha256').update(`${purpose}:${workerId}:${taskId}`).digest();
  return h.readUIntBE(0, 6) / 2 ** 48;
}

/**
 * How many hidden checks to show next to `realCount` normal tasks: one per (EVERY - 1) normal
 * tasks, so 1 in EVERY of the whole list. At least one while any are left, so a worker is never
 * shown an empty list only because the normal tasks ran out.
 */
export function hiddenChecksWanted(realCount: number, hiddenAvailable: number): number {
  const wanted = Math.max(1, Math.ceil(realCount / (HIDDEN_CHECK_EVERY - 1)));
  return Math.min(hiddenAvailable, wanted);
}

/**
 * @param real    normal tasks this worker may see (kind 'ai' or 'platform')
 * @param hidden  hidden checks this worker has not answered yet (kind 'golden')
 * @param sinceLastHidden  normal answers this worker gave since their last hidden check
 */
export function mixTaskList<T extends Mixable>(workerId: string, real: readonly T[], hidden: readonly T[], sinceLastHidden: number): T[] {
  // Sort by a fixed per-worker place. Each place is worked out once, not on every comparison.
  const byPlace = (items: readonly T[], purpose: string): T[] =>
    items
      .map((t) => ({ t, place: stablePlace(workerId, t.id, purpose) }))
      .sort((a, b) => a.place - b.place || a.t.id.localeCompare(b.t.id))
      .map((x) => x.t);

  // Which checks: a fixed per-worker order, so the same ones stay in the list until answered.
  const chosen = byPlace(hidden, 'pick').slice(0, hiddenChecksWanted(real.length, hidden.length));

  // AI tasks first, oldest first: an AI is waiting for those right now.
  const ai = real.filter((t) => t.kind === 'ai').sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));

  // Everything else in a fixed per-worker order. Different workers get different orders, which
  // also spreads them over the tasks instead of everyone starting the same one.
  // The place uses a different hash from the pick above; otherwise the picked checks (the lowest
  // pick values) would all bunch up at the start of the list.
  const rest = byPlace([...real.filter((t) => t.kind !== 'ai'), ...chosen], 'place');

  const list = [...ai, ...rest];

  // Overdue: a full round of normal answers without a check. Put the next check on top.
  if (sinceLastHidden >= HIDDEN_CHECK_EVERY - 1) {
    const i = list.findIndex((t) => t.kind === 'golden');
    if (i > 0) list.unshift(...list.splice(i, 1));
  }
  return list;
}
