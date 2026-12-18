// A recording sent as proof of written work: the person's voice, or their screen. Made in the page, kept like a
// photo: deleted PHOTO_RULES.keepDays after upload. Only the person who is on the task can add one, and only the
// account that asked can fetch it.
import { randomBytes } from 'node:crypto';
import { PHOTO_RULES } from '../contract.ts';
import { jobOf } from '../accounts/job-spec.ts';
import { getDb, now } from '../db.ts';
import { fail, type WorkerRow } from '../session.ts';

export const MEDIA_MAX_BYTES = 8_000_000;
const PER_TASK = 5;
const DAY_MS = 24 * 3_600_000;

/** The type a file really is, by its first bytes: WebM, MP4 or Ogg. */
export function mediaType(b: Uint8Array): 'video/webm' | 'video/mp4' | 'audio/ogg' | null {
  if (b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'video/mp4';
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'audio/ogg';
  return null;
}

export function saveMedia(w: WorkerRow, taskId: string, body: Uint8Array): { mediaId: string } {
  const db = getDb();
  const task = db.prepare("SELECT job FROM tasks WHERE id = ? AND answer_type = 'text' AND state IN ('open', 'answered')").get(taskId) as { job: string | null } | undefined;
  const kind = task && jobOf(task)?.proof?.recording;
  if (!kind) return fail(409, 'bad_media', 'This task takes no recording.');
  const mine = db.prepare("SELECT 1 FROM answers WHERE task_id = ? AND worker_id = ? AND check_state = 'started'").get(taskId, w.id);
  if (!mine) return fail(409, 'not_started', 'Please open the task first.');
  if (body.byteLength > MEDIA_MAX_BYTES) return fail(400, 'bad_media', 'That recording is too long. Record a shorter one.');
  const type = mediaType(body);
  if (!type) return fail(400, 'bad_media', 'That file is not a recording this site can play.');
  // Only so many takes are kept: the oldest goes, unless it was already sent as proof.
  db.prepare(
    `DELETE FROM media WHERE id IN (SELECT m.id FROM media m WHERE m.task_id = @t AND m.worker_id = @w
       AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = @t AND a.worker_id = @w AND instr(COALESCE(a.proof, ''), m.id) > 0)
       ORDER BY m.created_at DESC, m.rowid DESC LIMIT -1 OFFSET @keep)`,
  ).run({ t: taskId, w: w.id, keep: PER_TASK - 1 });
  const mediaId = `md_${randomBytes(16).toString('base64url')}`;
  // Browsers name a sound-only WebM or MP4 as audio; the box is the same, so go by what the task asked for.
  const mime = kind === 'audio' ? type.replace('video/', 'audio/') : type;
  db.prepare('INSERT INTO media (id, worker_id, task_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(mediaId, w.id, taskId, mime, Buffer.from(body), now());
  return { mediaId };
}

/** The recording a person names in their proof: theirs, for this task. */
export function mediaForAnswer(id: unknown, workerId: string, taskId: string): string {
  const row = typeof id === 'string' ? getDb().prepare('SELECT id FROM media WHERE id = ? AND worker_id = ? AND task_id = ? AND data IS NOT NULL').get(id, workerId, taskId) : undefined;
  if (!row) return fail(400, 'bad_job_proof', 'Record it again: that recording is not there.');
  return id as string;
}

export function mediaForAsker(aiClientId: string, taskId: string, mediaId: string): { bytes: Buffer; mime: string } | null {
  const row = getDb()
    .prepare('SELECT m.data, m.mime FROM media m JOIN tasks t ON t.id = m.task_id WHERE m.id = ? AND m.task_id = ? AND t.ai_client_id = ?')
    .get(mediaId, taskId, aiClientId) as { data: Buffer | null; mime: string } | undefined;
  return row?.data ? { bytes: row.data, mime: row.mime } : null;
}

export function deleteOldMedia(at: number = now()): void {
  getDb().prepare('UPDATE media SET data = NULL WHERE data IS NOT NULL AND created_at < ?').run(at - PHOTO_RULES.keepDays * DAY_MS);
}
