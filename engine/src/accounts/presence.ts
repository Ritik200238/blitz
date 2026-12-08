// When each worker's page last synced (POST /api/worker/sync, every ~2 s). Kept in memory on purpose:
// it only needs to answer "is this page open right now?", and after a restart every open page syncs
// again within seconds. last_seen_at cannot answer it: every call a worker makes updates that.
const lastSync = new Map<string, number>();

/** A page that synced this recently is open. */
export const ONLINE_WINDOW_MS = 30_000;

/** Since when the page has been saying "connected, and my wallet has no pay line" without a break. */
const noLine = new Map<string, number>();

/** `lacksPayLine`: the wallet is connected to us and reports no pay line at all. */
export function noteSync(workerId: string, at = Date.now(), lacksPayLine = false): void {
  // A gap in syncing breaks the run: we only believe what an open page keeps saying.
  if (!lacksPayLine) noLine.delete(workerId);
  else if (!noLine.has(workerId) || !syncedRecently(workerId, at)) noLine.set(workerId, at);
  lastSync.set(workerId, at);
}

export function noPayLineSince(workerId: string, at = Date.now()): number | null {
  return syncedRecently(workerId, at) ? (noLine.get(workerId) ?? null) : null;
}

export function syncedRecently(workerId: string, at = Date.now()): boolean {
  return at - (lastSync.get(workerId) ?? 0) <= ONLINE_WINDOW_MS;
}

export function resetPresenceForTests(): void {
  lastSync.clear();
  noLine.clear();
}
