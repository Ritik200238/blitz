// When each worker's page last synced (POST /api/worker/sync, every ~2 s). Kept in memory on purpose:
// it only needs to answer "is this page open right now?", and after a restart every open page syncs
// again within seconds. last_seen_at cannot answer it: every call a worker makes updates that.
const lastSync = new Map<string, number>();

/** A page that synced this recently is open. */
export const ONLINE_WINDOW_MS = 30_000;

export function noteSync(workerId: string, at = Date.now()): void {
  lastSync.set(workerId, at);
}

export function syncedRecently(workerId: string, at = Date.now()): boolean {
  return at - (lastSync.get(workerId) ?? 0) <= ONLINE_WINDOW_MS;
}

export function resetPresenceForTests(): void {
  lastSync.clear();
}
