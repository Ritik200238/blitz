// Checks that a webhook call really came from Blitz (engine flows/events-feed.ts signs every one).
//
//   import { verifyWebhook } from 'blitz-ask-human';
//   const event = verifyWebhook(rawBody, req.headers['blitz-signature'], process.env.BLITZ_WEBHOOK_SECRET);
//   if (!event) return res.status(400).end();
//   // event.type: 'question.answered' | 'question.settled' | ... ; fetch the answers with your key.
//
// Use the raw body exactly as it arrived: parsing and re-printing JSON changes the bytes and the check fails.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface BlitzEvent {
  id: number;
  type: 'question.answered' | 'question.settled' | 'question.expired' | 'question.cancelled' | 'question.no_agreement' | 'ping'
    // Written work (where the server has it on): a piece to review, someone applied, a backup moved up, a person sent a message.
    | 'work.submitted' | 'work.application' | 'work.standby_moved_up' | 'work.message'
    // Jobs: a check-in was paid, a bonus or money back was claimed, a shift started or ended, someone asks for more time.
    | 'job.checkin' | 'job.claim' | 'job.shift_started' | 'job.shift_ended' | 'job.more_time' | 'job.repeated' | 'job.repeat_skipped' | 'balance.low';
  taskId: string | null;
  state: string | null;
  at: number;
}

/** Older than this, a signed call is refused, so a recorded one cannot be sent again later. */
export const WEBHOOK_TOLERANCE_MS = 5 * 60_000;

/** The event when the signature is right and fresh; null otherwise. */
export function verifyWebhook(rawBody: string, header: string | null | undefined, secret: string, nowMs = Date.now()): BlitzEvent | null {
  if (!header || !secret) return null;
  const m = /^t=(\d{1,16}),v1=([0-9a-f]{64})$/.exec(header.trim());
  if (!m) return null;
  const t = Number(m[1]);
  if (Math.abs(nowMs - t) > WEBHOOK_TOLERANCE_MS) return null;
  const want = createHmac('sha256', secret).update(`${m[1]}.${rawBody}`).digest();
  const got = Buffer.from(m[2]!, 'hex');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    return JSON.parse(rawBody) as BlitzEvent;
  } catch {
    return null;
  }
}
