// A wallet restored from a backup has its keys but not its pay line: a pay line's data lives only in the browser
// that opened it, and old copies of it must never be reused (fiber-docs operate/backup.mdx). The money on that
// line is still the worker's.
// Closing from our side is a forced close: the money does not go straight to the wallet's own address. After the
// waiting time (one epoch, about 4 hours) the safety watcher collects the worker's share into its own wallet (seen on
// testnet 2026-12-09), and flows/refund.ts then sends the same amount on to the wallet's address. Cashing out from
// the old browser is faster, so the page offers that first.
import { noPayLineSince } from '../accounts/presence.ts';
import { workerView } from '../accounts/views.ts';
import type { WorkerView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { getHub } from '../fiber/hub.ts';
import { fail, type WorkerRow } from '../session.ts';
import { errorText } from '../util.ts';

/** The page must have said "connected, and I have no pay line" for this long, so a wallet still loading is not believed. */
export const NO_LINE_FOR_MS = 20_000;
/** Closing a pay line costs us a transaction and locks money for hours: once a day per wallet is plenty. */
const AGAIN_AFTER_MS = 24 * 60 * 60_000;

export async function recoverPayLine(w: WorkerRow): Promise<{ worker: WorkerView }> {
  const db = getDb();
  const at = now();
  if (w.channel_state !== 'ready' || !w.channel_id) return fail(409, 'no_pay_line', 'There is no open pay line to close.');
  const since = noPayLineSince(w.id, at);
  if (since === null || at - since < NO_LINE_FOR_MS) {
    return fail(409, 'line_not_lost', 'Your wallet has not shown that the pay line is missing. Keep this page open for half a minute and try again.');
  }
  const done = db.prepare("SELECT 1 FROM events WHERE worker_id = ? AND type = 'payline.recover' AND at > ? LIMIT 1").get(w.id, at - AGAIN_AFTER_MS);
  if (done) return fail(429, 'already_asked', 'We already closed a pay line for this wallet today.');
  try {
    await getHub().forceCloseChannel(w.channel_id);
  } catch (e) {
    console.warn(`[recover] could not close ${w.channel_id}: ${errorText(e)}`);
    return fail(503, 'close_failed', 'We could not close the old pay line just now. Please try again in a minute.');
  }
  logEvent('payline.recover', { workerId: w.id }, { channelId: w.channel_id });
  return { worker: workerView(db.prepare('SELECT * FROM workers WHERE id = ?').get(w.id) as WorkerRow) };
}
