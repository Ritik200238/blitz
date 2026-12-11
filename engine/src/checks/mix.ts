// Mixing hidden checks into a worker's task list (PRD feature 12). Pure: same inputs, same list.
//
// Three things matter here:
//  1. About 1 task in HIDDEN_CHECK_EVERY is a hidden check.
//  2. The list is stable per worker: polling again must not reshuffle it, or the checks would
//     visibly jump around (and give themselves away).
//  3. A worker who always takes the top task must still meet hidden checks. So tasks never change
//     their order relative to each other (every task has a fixed per-worker place), and when a
//     worker has gone long enough without a check, the next check moves to the top. "Long enough"
//     differs per worker and per check (2 to 6 answers, 4 on average), so it is not a rhythm to learn.
//
// The caller passes a seed made from the worker id and a server secret, not the bare worker id: a worker
// knows their own id and every task id, and could otherwise work out where the checks are.
import { createHash } from 'node:crypto';
import { HIDDEN_CHECK_EVERY } from '../contract.ts';

export interface Mixable {
  id: string;
  kind: string; // 'ai' | 'platform' | 'golden'
  /** Above 1: a better-paid task this worker has earned. */
  min_level?: number;
  created_at: number;
  /** Human-only work: a photo taken for the task, or someone near a place. Another AI cannot fake these. */
  photo?: number;
  near_lat?: number | null;
}

/** Work only a person can do: it leads the list (plan C4). */
export const isHumanOnly = (t: Mixable): boolean => t.photo === 1 || (t.near_lat !== undefined && t.near_lat !== null);

/** A fixed pseudo-random place in [0, 1) for one (worker, task, purpose). Stable; secret only if the seed is. */
export function stablePlace(seed: string, taskId: string, purpose: string): number {
  const h = createHash('sha256').update(`${purpose}:${seed}:${taskId}`).digest();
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

const DUE_MIN = 2;
const DUE_MAX = 2 * (HIDDEN_CHECK_EVERY - 1) - DUE_MIN;

/** After how many normal answers this check moves to the top: DUE_MIN..DUE_MAX, HIDDEN_CHECK_EVERY - 1 on average. */
export function dueAfter(seed: string, checkId: string): number {
  return DUE_MIN + Math.floor(stablePlace(seed, checkId, 'due') * (DUE_MAX - DUE_MIN + 1));
}

/**
 * @param seed a per-worker seed (see the note at the top)
 * @param real    normal tasks this worker may see (kind 'ai' or 'platform')
 * @param hidden  hidden checks this worker has not answered yet (kind 'golden')
 * @param sinceLastHidden  normal answers this worker gave since their last hidden check
 */
export function mixTaskList<T extends Mixable>(seed: string, real: readonly T[], hidden: readonly T[], sinceLastHidden: number): T[] {
  // Sort by a fixed per-worker place. Each place is worked out once, not on every comparison.
  const byPlace = (items: readonly T[], purpose: string): T[] =>
    items
      .map((t) => ({ t, place: stablePlace(seed, t.id, purpose) }))
      .sort((a, b) => a.place - b.place || a.t.id.localeCompare(b.t.id))
      .map((x) => x.t);

  // Which checks: a fixed per-worker order, so the same ones stay in the list until answered.
  const chosen = byPlace(hidden, 'pick').slice(0, hiddenChecksWanted(real.length, hidden.length));

  // AI tasks first, oldest first: an AI is waiting for those right now. Among them, work only a person can do
  // (a photo, being near a place) leads: it is what the person is uniquely here for.
  const ai = real
    .filter((t) => t.kind === 'ai')
    .sort((a, b) => Number(isHumanOnly(b)) - Number(isHumanOnly(a)) || a.created_at - b.created_at || a.id.localeCompare(b.id));

  // Everything else in a fixed per-worker order. Different workers get different orders, which
  // also spreads them over the tasks instead of everyone starting the same one.
  // The place uses a different hash from the pick above; otherwise the picked checks (the lowest
  // pick values) would all bunch up at the start of the list.
  const others = real.filter((t) => t.kind !== 'ai');
  const earned = byPlace(others.filter((t) => (t.min_level ?? 1) > 1), 'place');
  const rest = byPlace([...others.filter((t) => (t.min_level ?? 1) <= 1), ...chosen], 'place');

  // Better-paid tasks the worker has earned come right after the AI's, so earning them shows.
  const list = [...ai, ...earned, ...rest];

  // Overdue: enough normal answers without a check. Put the next check on top.
  const i = list.findIndex((t) => t.kind === 'golden');
  if (i > 0 && sinceLastHidden >= dueAfter(seed, list[i]!.id)) list.unshift(...list.splice(i, 1));
  return list;
}
