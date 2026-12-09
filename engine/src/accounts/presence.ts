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

// ---- Is the page on screen? ----
// Fiber closes a pay line by force when the wallet does not answer a payment step within 30 s
// (fiber/channel.rs PEER_CHANNEL_RESPONSE_TIMEOUT, v0.10.1), and a phone freezes a page soon after it leaves the
// screen. So a payment to a person starts only while their page says it is in front, and said so very recently.

/** A page in front syncs every ~2 s; one whose last "in front" is older than this has probably been frozen. */
export const IN_FRONT_WINDOW_MS = 8_000;
/** The page's last word on being on screen. No entry: a page or script that never says (counted as in front). */
const front = new Map<string, { visible: boolean; at: number }>();

export function noteVisible(workerId: string, visible: boolean | undefined, at = Date.now()): void {
  if (visible === undefined) return;
  front.set(workerId, { visible, at });
}

/** May a payment to this person start now? */
export function inFront(workerId: string, at = Date.now()): boolean {
  const f = front.get(workerId);
  if (!f) return true;
  return f.visible && at - f.at <= IN_FRONT_WINDOW_MS;
}

export function resetPresenceForTests(): void {
  lastSync.clear();
  noLine.clear();
  front.clear();
}
