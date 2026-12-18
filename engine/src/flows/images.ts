// Pictures an asker shows with a question (a design to rate, two logos to choose between, a screen to tap).
// Only JPEG, with hidden data removed, under an address nobody can guess. Deleted after FORMAT_RULES.imageKeepDays.
// What is in a picture cannot be screened by rules: people can report the task (flows/reports.ts).
import { randomBytes } from 'node:crypto';
import { FORMAT_RULES } from '../contract.ts';
import { fingerprint, stripJpeg } from '../accounts/photos.ts';
import { getDb, now } from '../db.ts';
import { fail } from '../session.ts';

const DAY_MS = 24 * 3_600_000;
const ID = /^im_[A-Za-z0-9_-]{22}$/;

/** A free test key costs nothing to make, so it may keep little, and all free keys together not much. */
export const FREE_KEY_IMAGES = 30;
export const FREE_IMAGES_TOTAL_BYTES = 300_000_000;

export function saveImage(aiClientId: string, body: Uint8Array): { imageId: string; width: number; height: number } {
  if (body.byteLength === 0 || body.byteLength > FORMAT_RULES.imageMaxBytes) return fail(400, 'bad_image', `Send a JPEG of at most ${FORMAT_RULES.imageMaxBytes} bytes.`);
  const db = getDb();
  // The quotas first: reading a picture takes real work, so a full key must not be able to ask for it.
  const free = (db.prepare('SELECT is_demo FROM ai_clients WHERE id = ?').get(aiClientId) as { is_demo: number } | undefined)?.is_demo === 1;
  const cap = free ? FREE_KEY_IMAGES : FORMAT_RULES.imagesPerKey;
  const n = db.prepare('SELECT COUNT(*) AS n FROM ask_images WHERE ai_client_id = ?').get(aiClientId) as { n: number };
  if (n.n >= cap) return fail(429, 'too_many_open', `This key can keep ${cap} pictures at once.`);
  if (free) {
    const all = db.prepare('SELECT COALESCE(SUM(LENGTH(i.data)), 0) AS n FROM ask_images i JOIN ai_clients a ON a.id = i.ai_client_id WHERE a.is_demo = 1').get() as { n: number };
    if (all.n + body.byteLength > FREE_IMAGES_TOTAL_BYTES) return fail(429, 'too_many_open', 'Free test keys cannot upload more pictures just now. Try again tomorrow.');
  }
  const clean = stripJpeg(body);
  const info = clean && fingerprint(clean);
  if (!clean || !info) return fail(400, 'bad_image', 'That file is not a readable JPEG picture.');
  if (Math.max(info.width, info.height) > FORMAT_RULES.imageMaxSide) return fail(400, 'bad_image', `The picture must be at most ${FORMAT_RULES.imageMaxSide} pixels on its longest side.`);
  const imageId = `im_${randomBytes(16).toString('base64url')}`;
  db.prepare('INSERT INTO ask_images (id, ai_client_id, data, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(imageId, aiClientId, clean, info.width, info.height, now());
  return { imageId, width: info.width, height: info.height };
}

export function imageBytes(id: string): Buffer | null {
  if (!ID.test(id)) return null;
  const row = getDb().prepare('SELECT data FROM ask_images WHERE id = ?').get(id) as { data: Buffer } | undefined;
  return row?.data ?? null;
}

/** A question may only show the asker's own pictures. */
export function requireOwnImages(aiClientId: string, ids: readonly (string | null | undefined)[]): void {
  const mine = getDb().prepare('SELECT 1 FROM ask_images WHERE id = ? AND ai_client_id = ?');
  for (const id of ids) if (id && !(ID.test(id) && mine.get(id, aiClientId))) fail(422, 'bad_image', 'Send the id of a picture you uploaded (POST /api/images).');
}

/** The pictures a question shows. */
export function imagesOfTask(taskId: string): string[] {
  const t = getDb().prepare('SELECT image, option_images FROM tasks WHERE id = ?').get(taskId) as { image: string | null; option_images: string | null } | undefined;
  if (!t) return [];
  const options = t.option_images ? (JSON.parse(t.option_images) as (string | null)[]) : [];
  return [t.image, ...options].filter((x): x is string => !!x);
}

export function deleteImages(ids: readonly string[]): void {
  const one = getDb().prepare('DELETE FROM ask_images WHERE id = ?');
  for (const id of ids) one.run(id);
}

/** Old pictures, and ones uploaded a day ago that no question ever used. */
export function deleteOldImages(at: number = now()): void {
  const db = getDb();
  db.prepare('DELETE FROM ask_images WHERE created_at < ?').run(at - FORMAT_RULES.imageKeepDays * DAY_MS);
  db.prepare(
    `DELETE FROM ask_images WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.ai_client_id = ask_images.ai_client_id
       AND (t.image = ask_images.id OR instr(COALESCE(t.option_images, ''), ask_images.id) > 0))`,
  ).run(at - DAY_MS);
}
