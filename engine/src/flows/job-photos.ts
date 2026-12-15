// The photos people sent on a job, for the AI that posted it: keep or drop each one (its own sorting; pay is decided
// when the work is reviewed), and download them as one zip. We delete photos some days after they are paid
// (PHOTO_RULES.keepDays), so the zip is how an AI keeps a collection.
import type { PhotoPick } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { fail } from '../session.ts';
import { handleOf } from '../accounts/people.ts';
import { makeZip, type ZipFile } from '../zip.ts';

/** The most photos in one zip; ask for the next page for more. 50 × 1.5 MB at most keeps one zip (and the engine's
 *  memory while building it) under 75 MB. */
export const ZIP_PAGE = 50;

function ownJob(aiClientId: string, taskId: string): void {
  const t = getDb().prepare("SELECT ai_client_id FROM tasks WHERE id = ? AND kind = 'ai' AND answer_type = 'text' AND job IS NOT NULL").get(taskId) as
    | { ai_client_id: string }
    | undefined;
  if (!t || t.ai_client_id !== aiClientId) fail(404, 'not_found', 'No such job.');
}

interface Row { id: string; sha256: string; worker_id: string; created_at: number; has: number; kind: 'proof' | 'checkin' | 'receipt'; pick: PhotoPick | null }

/** Every photo used on the job (proof, check-ins, receipts), oldest first. Photos still on someone's screen are not the AI's. */
function rows(taskId: string): Row[] {
  return getDb()
    .prepare(
      `SELECT p.id, p.sha256, p.worker_id, p.created_at, p.data IS NOT NULL AS has,
              CASE WHEN EXISTS (SELECT 1 FROM job_checkins c WHERE c.photo_id = p.id) THEN 'checkin'
                   WHEN EXISTS (SELECT 1 FROM job_claims j WHERE j.photo_id = p.id) THEN 'receipt' ELSE 'proof' END AS kind,
              k.pick
       FROM photos p LEFT JOIN photo_picks k ON k.task_id = p.task_id AND k.sha256 = p.sha256
       WHERE p.task_id = ? AND p.answer_id IS NOT NULL ORDER BY p.created_at, p.id`,
    )
    .all(taskId) as Row[];
}

/** The AI's keep/drop marks on this job, by SHA-256 (for the work view). */
export function picksOf(taskId: string): Record<string, PhotoPick> {
  const out: Record<string, PhotoPick> = {};
  for (const r of getDb().prepare('SELECT sha256, pick FROM photo_picks WHERE task_id = ?').all(taskId) as { sha256: string; pick: PhotoPick }[]) out[r.sha256] = r.pick;
  return out;
}

export function pickPhoto(aiClientId: string, taskId: string, sha: string, body: Record<string, unknown>): { sha256: string; pick: PhotoPick | null } {
  ownJob(aiClientId, taskId);
  for (const k of Object.keys(body)) if (k !== 'pick') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a pick: pick.`);
  const pick = body.pick;
  if (pick !== 'keep' && pick !== 'drop' && pick !== null) return fail(400, 'bad_pick', 'pick must be "keep", "drop" or null.');
  if (!/^[0-9a-f]{64}$/.test(sha) || !rows(taskId).some((r) => r.sha256 === sha)) return fail(404, 'not_found', 'No such photo on this job.');
  const db = getDb();
  if (pick === null) db.prepare('DELETE FROM photo_picks WHERE task_id = ? AND sha256 = ?').run(taskId, sha);
  else
    db.prepare('INSERT INTO photo_picks (task_id, sha256, pick, at) VALUES (?, ?, ?, ?) ON CONFLICT (task_id, sha256) DO UPDATE SET pick = excluded.pick, at = excluded.at').run(
      taskId,
      sha,
      pick,
      now(),
    );
  return { sha256: sha, pick };
}

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);

/**
 * The job's photos as a zip, in a folder per person: proof-, checkin- and receipt- names with the time sent (UTC)
 * and the start of the SHA-256. only 'kept': just those marked keep; else everything not dropped. Photos we already
 * deleted are left out and counted. page: 1, 2, ... of ZIP_PAGE photos each.
 */
export function photosZip(aiClientId: string, taskId: string, only: 'kept' | 'all', page: number): { zip: Buffer; count: number; gone: number; more: boolean } {
  ownJob(aiClientId, taskId);
  if (!Number.isSafeInteger(page) || page < 1) fail(400, 'bad_page', 'page must be 1 or more.');
  const wanted = rows(taskId).filter((r) => (only === 'kept' ? r.pick === 'keep' : r.pick !== 'drop'));
  const here = wanted.filter((r) => r.has === 1);
  const slice = here.slice((page - 1) * ZIP_PAGE, page * ZIP_PAGE);
  if (slice.length === 0) fail(404, 'no_photos', only === 'kept' ? 'No kept photos on this job (yet).' : 'No photos on this job (yet), or none left on this page.');
  const db = getDb();
  const data = db.prepare('SELECT data FROM photos WHERE id = ?');
  const files: ZipFile[] = slice.map((r) => ({
    name: `${safe(handleOf(r.worker_id))}/${r.kind}-${stamp(r.created_at)}-${r.sha256.slice(0, 8)}.jpg`,
    data: (data.get(r.id) as { data: Buffer }).data,
    at: r.created_at,
  }));
  return { zip: makeZip(files), count: files.length, gone: wanted.length - here.length, more: here.length > page * ZIP_PAGE };
}
