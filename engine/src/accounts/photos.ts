// Photo proof (contract.ts PHOTO_RULES): a person attaches a photo taken for a task to their answer.
//
// What this file guarantees:
//  - Only a real JPEG is kept, at most PHOTO_RULES.maxSide pixels on its longest side.
//  - Hidden data is removed before anything is stored: every APP1-APP15 block (EXIF with GPS, phone model and
//    time; XMP; ICC) and comments. The page already redraws the photo, which drops them too; this makes it
//    true even for a page that did not.
//  - The same photo cannot be used twice: an exact copy (SHA-256) or one that looks the same after resizing or
//    re-saving (a 64-bit "difference hash", dHash) is refused. Honest limit: this catches reused photos, not a
//    carefully staged new one.
//  - The photo must be sent after the task was opened, and the file's own time must not be older than that
//    (with a little room for a phone's clock). The file time comes from the page, so it is a weak check.
//  - Photos are deleted PHOTO_RULES.keepDays after they were paid, and soon after they can no longer be paid.
//    The fingerprints stay, so a deleted photo still cannot be sent again.
import { jobOf, slotsOf } from './job-spec.ts';
import type { JobSpec } from '../contract.ts';
import jpeg from 'jpeg-js';
import { PHOTO_RULES } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newId, sha256Hex } from '../util.ts';

/** A file time this far before the task was opened still counts (phone clocks drift a little). (our choice) */
export const CLOCK_SLACK_MS = 5 * 60_000;
/** Two photos whose dHash differs in this many bits or fewer are "the same photo". (our choice: resizing and
 *  re-saving change 0-3 bits; two separate shots of the same door differ in far more) */
export const SAME_PHOTO_BITS = 4;
/** Retakes allowed per person per task, so one person cannot fill our disk. (our choice) */
export const MAX_UPLOADS_PER_TASK = 8;
/** No photo is kept longer than this, whatever happened to its payment. */
export const MAX_KEEP_DAYS = 2 * PHOTO_RULES.keepDays;
/** A photo nobody's answer used is deleted after this long. */
export const UNUSED_PHOTO_MS = 60 * 60_000;
const MIN_SIDE = 160;

// ---------------------------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------------------------

/**
 * The JPEG with every APP1-APP15 and comment block removed. null when the bytes are not a well-formed JPEG
 * (start marker, blocks with lengths that fit, a start-of-scan). APP0 (JFIF) is kept: it holds no personal data.
 */
export function stripJpeg(input: Uint8Array): Buffer | null {
  const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    // Markers with no length: TEM and RSTn. Outside the scan they should not appear; keep them as they are.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (marker === 0xd9) return null; // end of image before any scan
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    const hidden = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!hidden) out.push(b.subarray(i, i + 2 + len));
    if (marker === 0xda) {
      // Start of scan: the picture data follows to the end. Anything after the end marker is dropped.
      const rest = b.subarray(i + 2 + len);
      const end = lastEoi(rest);
      if (end < 0) return null;
      out.push(rest.subarray(0, end + 2));
      return Buffer.concat(out);
    }
    i += 2 + len;
  }
  return null;
}

function lastEoi(b: Buffer): number {
  for (let j = b.length - 2; j >= 0; j--) if (b[j] === 0xff && b[j + 1] === 0xd9) return j;
  return -1;
}

export interface Decoded {
  width: number;
  height: number;
  /** 64-bit difference hash as 16 hex characters. */
  dhash: string;
}

/** Decodes the JPEG (bounded in size and memory) and fingerprints it. null when it cannot be decoded. */
export function fingerprint(jpegBytes: Buffer): Decoded | null {
  let img: { width: number; height: number; data: Uint8Array };
  try {
    img = jpeg.decode(jpegBytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 96 });
  } catch {
    return null;
  }
  if (!img.width || !img.height) return null;
  return { width: img.width, height: img.height, dhash: dHash(img.data, img.width, img.height) };
}

/**
 * Difference hash: the picture shrunk to 9x8 grey squares (each the average of its area), then one bit per
 * pair of neighbours: is the left one brighter? Stays the same when the photo is resized or re-saved.
 */
export function dHash(rgba: Uint8Array, width: number, height: number): string {
  const W = 9;
  const H = 8;
  const grey = new Float64Array(W * H);
  for (let gy = 0; gy < H; gy++) {
    const y0 = Math.floor((gy * height) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / H));
    for (let gx = 0; gx < W; gx++) {
      const x0 = Math.floor((gx * width) / W);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / W));
      let sum = 0;
      let n = 0;
      // Every second pixel in each direction is plenty for an average, and four times faster.
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const p = (y * width + x) * 4;
          sum += 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
          n += 1;
        }
      }
      grey[gy * W + gx] = sum / n;
    }
  }
  let bits = 0n;
  for (let gy = 0; gy < H; gy++) {
    for (let gx = 0; gx < W - 1; gx++) bits = (bits << 1n) | (grey[gy * W + gx]! > grey[gy * W + gx + 1]! ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

/**
 * A picture with almost no detail (a plain wall, the sky, a dark night) hashes to nearly all 0s or all 1s, so two
 * honest, different photos would look "the same". Such a hash is not compared; the exact-copy check still is.
 */
const MIN_DETAIL_BITS = 8;
export function hasDetail(dhash: string): boolean {
  const ones = hammingDistance(dhash, '0000000000000000');
  return ones >= MIN_DETAIL_BITS && ones <= 64 - MIN_DETAIL_BITS;
}

export function hammingDistance(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x > 0n) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// Receiving a photo
// ---------------------------------------------------------------------------------------------

interface PhotoTaskRow {
  id: string;
  kind: string;
  photo: number;
  state: string;
  expires_at: number | null;
}

export interface SavedPhoto {
  photoId: string;
  sha256: string;
  bytes: number;
}

/** How many more photos than a plain photo task a job may take from one person: its proof photos, one per
 *  check-in and some receipts, each with a retake. 0 when the job takes none. */
function jobPhotoRoom(job: JobSpec): number {
  const proof = job.proof?.photos?.max ?? 0;
  const shift = job.pay?.type === 'hourly' ? slotsOf(job.pay) : 0;
  const receipts = job.expensesMax ? 10 : 0;
  return 2 * (proof + shift + receipts);
}

/**
 * Stores a photo for this worker's answer to this task. The worker must have opened the task. Refuses a
 * photo used before (by anyone), and one whose file time is older than the moment the task was opened.
 */
export function savePhoto(w: WorkerRow, taskId: string, body: Uint8Array, takenAt: number | null): SavedPhoto {
  const db = getDb();
  const at = now();
  const task = db.prepare('SELECT id, kind, photo, state, expires_at, job FROM tasks WHERE id = ?').get(taskId) as (PhotoTaskRow & { job: string | null }) | undefined;
  if (!task || task.kind === 'test') return fail(404, 'no_task', 'That task does not exist.');
  const job = jobOf(task);
  const jobPhotos = job ? jobPhotoRoom(job) : 0;
  if (task.photo !== 1 && jobPhotos === 0) return fail(409, 'no_photo_needed', 'This task does not take a photo.');
  // A job keeps taking check-in and receipt photos from people already on it after it stops taking new people.
  const open = task.state === 'open' || (job !== null && task.state === 'answered');
  if (!open || (job === null && task.expires_at !== null && task.expires_at <= at)) return fail(409, 'task_closed', 'That task is no longer open.');
  // started_at less any time added on request (flows/more-time.ts): when they really opened it.
  const mine = db.prepare("SELECT started_at - extended_ms AS started_at, check_state FROM answers WHERE task_id = ? AND worker_id = ?").get(taskId, w.id) as
    | { started_at: number; check_state: string }
    | undefined;
  if (!mine) return fail(409, 'not_started', 'Please open the task first.');
  if (mine.check_state !== 'started') return fail(409, 'already_answered', 'You already answered this task.');
  const tries = db.prepare('SELECT COUNT(*) AS n FROM photos WHERE task_id = ? AND worker_id = ?').get(taskId, w.id) as { n: number };
  if (tries.n >= MAX_UPLOADS_PER_TASK + jobPhotos) return fail(429, 'too_many_photos', 'That is enough tries for one task. Please send the answer with the last photo, or skip the task.');

  if (body.byteLength === 0) return fail(400, 'no_photo', 'No photo came through. Please try again.');
  if (body.byteLength > PHOTO_RULES.maxBytes) return fail(400, 'photo_too_big', 'That photo is too big. Please take it again.');
  const clean = stripJpeg(body);
  if (!clean) return fail(400, 'not_a_photo', 'That file is not a JPEG photo.');
  const fp = fingerprint(clean);
  if (!fp) return fail(400, 'not_a_photo', 'That photo could not be read. Please take it again.');
  const longest = Math.max(fp.width, fp.height);
  if (longest > PHOTO_RULES.maxSide) return fail(400, 'photo_too_big', `The photo must be at most ${PHOTO_RULES.maxSide} pixels on its longest side.`);
  if (Math.min(fp.width, fp.height) < MIN_SIDE) return fail(400, 'photo_too_small', 'That photo is too small to see anything. Please take it again.');

  // The file's own time. A photo picked from the gallery usually has an older one.
  if (takenAt !== null && takenAt < mine.started_at - CLOCK_SLACK_MS) {
    logEvent('photo.refused', { workerId: w.id, taskId }, { why: 'old', ageMs: mine.started_at - takenAt });
    return fail(409, 'photo_old', 'This photo was taken before you opened the task. Please take a new one now.');
  }

  const sha256 = sha256Hex(clean);
  // Copies of my own earlier tries for this same task are fine (a retake of the same view); anyone else's are not.
  const others = "NOT (task_id = @task AND worker_id = @w)";
  const exact = db.prepare(`SELECT 1 FROM photos WHERE sha256 = @sha AND ${others}`).get({ sha: sha256, task: taskId, w: w.id });
  const near =
    exact ??
    (hasDetail(fp.dhash)
      ? (db.prepare(`SELECT dhash FROM photos WHERE ${others}`).all({ task: taskId, w: w.id }) as { dhash: string }[]).find(
          (p) => hammingDistance(p.dhash, fp.dhash) <= SAME_PHOTO_BITS,
        )
      : undefined);
  if (near) {
    logEvent('photo.refused', { workerId: w.id, taskId }, { why: exact ? 'same_bytes' : 'looks_same' });
    return fail(409, 'photo_seen', 'This looks like a photo that was sent before. Please take your own, from where you stand, a little differently.');
  }

  const id = newId('ph');
  db.prepare(
    `INSERT INTO photos (id, worker_id, task_id, sha256, dhash, bytes, width, height, data, taken_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, w.id, taskId, sha256, fp.dhash, clean.length, fp.width, fp.height, clean, takenAt, at);
  logEvent('photo.saved', { workerId: w.id, taskId }, { bytes: clean.length, removedBytes: body.byteLength - clean.length });
  return { photoId: id, sha256, bytes: clean.length };
}

/** The photo an answer may use: this worker's, for this task, not deleted, not used by another answer. */
export function photoForAnswer(photoId: unknown, workerId: string, taskId: string): { id: string; sha256: string } {
  if (typeof photoId !== 'string' || photoId.length > 40) return fail(400, 'photo_needed', 'This task needs a photo. Please take one.');
  const p = getDb()
    .prepare('SELECT id, sha256, answer_id, data IS NULL AS gone FROM photos WHERE id = ? AND worker_id = ? AND task_id = ?')
    .get(photoId, workerId, taskId) as { id: string; sha256: string; answer_id: string | null; gone: number } | undefined;
  if (!p || p.gone === 1) return fail(400, 'photo_needed', 'That photo is not here any more. Please take it again.');
  if (p.answer_id !== null) return fail(409, 'photo_used', 'That photo was already used for an answer.');
  return { id: p.id, sha256: p.sha256 };
}

/** The stored JPEG of an answer's photo, if it is still kept. */
export function photoBytesOfAnswer(answerId: string): Buffer | null {
  const r = getDb().prepare('SELECT data FROM photos WHERE answer_id = ? AND data IS NOT NULL').get(answerId) as { data: Buffer } | undefined;
  return r?.data ?? null;
}

// ---------------------------------------------------------------------------------------------
// Deleting
// ---------------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60_000;

/**
 * Deletes the photos we no longer need to keep. The fingerprints stay. Run by the ticker.
 *  - paid: PHOTO_RULES.keepDays after the payment (the AI has had it; it keeps its own copy)
 *  - not paid and never will be: the answer failed, or the task ended without paying this answer
 *  - never used by an answer: after UNUSED_PHOTO_MS
 *  - anything older than MAX_KEEP_DAYS (a payment that never finished must not keep a picture for ever)
 */
export function deleteOldPhotos(at: number = now()): number {
  const db = getDb();
  const rules: [string, string][] = [
    [
      'kept_days',
      `answer_id IN (SELECT answer_id FROM payments WHERE state = 'paid' AND paid_at <= @paidBefore)`,
    ],
    ['not_passed', `answer_id IN (SELECT id FROM answers WHERE check_state = 'failed')`],
    [
      'task_ended',
      `task_id IN (SELECT id FROM tasks WHERE state IN ('expired', 'cancelled', 'no_agreement'))
       AND (answer_id IS NULL OR answer_id NOT IN (SELECT answer_id FROM payments WHERE state != 'failed'))`,
    ],
    ['unused', 'answer_id IS NULL AND created_at <= @unusedBefore'],
    ['max_age', 'created_at <= @oldest'],
  ];
  let deleted = 0;
  db.transaction(() => {
    for (const [why, where] of rules) {
      const r = db
        .prepare(`UPDATE photos SET data = NULL, deleted_at = @at, delete_reason = @why WHERE data IS NOT NULL AND ${where}`)
        .run({ at, why, paidBefore: at - PHOTO_RULES.keepDays * DAY_MS, unusedBefore: at - UNUSED_PHOTO_MS, oldest: at - MAX_KEEP_DAYS * DAY_MS });
      deleted += r.changes;
    }
  })();
  if (deleted > 0) logEvent('photo.deleted', {}, { count: deleted });
  return deleted;
}

/** Our team removes a photo (a face, a number plate, the inside of a home). The answer and its pay stay. */
export function deletePhotoByTeam(photoId: string): boolean {
  const r = getDb()
    .prepare("UPDATE photos SET data = NULL, deleted_at = ?, delete_reason = 'team' WHERE id = ? AND data IS NOT NULL")
    .run(now(), photoId);
  if (r.changes > 0) logEvent('photo.deleted', {}, { photoId, by: 'team' });
  return r.changes > 0;
}
