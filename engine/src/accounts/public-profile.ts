// A person's public page, only if they switch it on: a name they chose, a short bio and a picture, next to what our
// records already say (level, paid answers, stars, languages). Everyone else stays anonymous.
import { PROFILE_PUBLIC_RULES, TRUST_LEVELS, type LeaderboardRes, type LeaderRow, type MyProfile, type PublicProfile, type TrustLevel } from '../contract.ts';
import { fingerprint, stripJpeg } from './photos.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { requireAllowed } from '../flows/screen.ts';
import { fail, type WorkerRow } from '../session.ts';
import { levelOfWorker } from './levels.ts';
import { handleOf } from './people.ts';
import { syncedRecently } from './presence.ts';
import { servicesOf } from './profile.ts';
import { workerLanguages } from './views.ts';

const WEEK_MS = 7 * 24 * 3_600_000;
const SHOWN = "w.public_profile = 1 AND w.profile_hidden = 0 AND w.blocked = 0 AND w.is_demo = 0 AND w.display_name IS NOT NULL";
/** A link, an address or a phone number would make a profile an advert. */
const CONTACT = /(https?:\/\/|www\.|\S+@\S+\.\S+|\+?\d[\d ()-]{7,}\d|\bt\.me\/|@[A-Za-z0-9_]{4,}|\b[a-z0-9-]{2,}\.(com|net|org|io|xyz|me|co|app|info|biz|in|ai|dev|ly|gg|shop|site|online|example)\b)/i;
/** A paid answer to a question anyone could take: an asker cannot make these up for one person. */
const OPEN_PAID = `p.state = 'paid' AND t.kind != 'tip' AND t.pool IS NULL AND NOT EXISTS (SELECT 1 FROM task_invites i WHERE i.task_id = t.id)`;

interface Row {
  id: string; display_name: string; bio: string | null; has_avatar: number; languages: string; country: string | null; city: string | null;
  paid: number; stars: number | null; rated: number;
}

export function myProfile(w: WorkerRow): MyProfile {
  const r = getDb().prepare('SELECT display_name, bio, public_profile, avatar IS NOT NULL AS a FROM workers WHERE id = ?').get(w.id) as {
    display_name: string | null; bio: string | null; public_profile: number; a: number;
  };
  return { id: handleOf(w.id), name: r.display_name, bio: r.bio, public: r.public_profile === 1, avatar: r.a === 1 };
}

function words(v: unknown, max: number, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') return fail(400, 'bad_profile', `${what} must be text.`);
  const t = v.normalize('NFKC').replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if ([...t].length > max) return fail(400, 'bad_profile', `${what} can be at most ${max} characters.`);
  if (CONTACT.test(t)) return fail(400, 'bad_profile', `${what} cannot hold links, addresses or phone numbers.`);
  if (t !== '') requireAllowed([t]);
  return t === '' ? null : t;
}

export function saveProfile(w: WorkerRow, body: Record<string, unknown>): MyProfile {
  for (const k of Object.keys(body)) if (!['name', 'bio', 'public'].includes(k)) fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a profile.`);
  const name = words(body.name, PROFILE_PUBLIC_RULES.nameMax, 'Your name');
  const bio = words(body.bio, PROFILE_PUBLIC_RULES.bioMax, 'Your bio');
  if (body.public !== undefined && typeof body.public !== 'boolean') fail(400, 'bad_profile', 'public is true or false.');
  if (body.public === true && name === null) fail(400, 'bad_profile', 'Choose a name before switching your public page on.');
  if (body.public === true && w.test_state !== 'passed') fail(409, 'test_first', 'Take the short test first, then switch your public page on.');
  getDb().prepare('UPDATE workers SET display_name = ?, bio = ?, public_profile = ? WHERE id = ?').run(name, bio, body.public === true ? 1 : 0, w.id);
  logEvent('worker.profile', { workerId: w.id }, { public: body.public === true });
  return myProfile(w);
}

export function saveAvatar(w: WorkerRow, bytes: Uint8Array): MyProfile {
  const clean = bytes.byteLength > 0 && bytes.byteLength <= PROFILE_PUBLIC_RULES.avatarMaxBytes ? stripJpeg(bytes) : null;
  const info = clean && fingerprint(clean);
  if (!clean || !info || Math.max(info.width, info.height) > PROFILE_PUBLIC_RULES.avatarMaxSide) {
    return fail(400, 'bad_profile', `The picture must be a JPEG of at most ${PROFILE_PUBLIC_RULES.avatarMaxSide} pixels.`);
  }
  getDb().prepare('UPDATE workers SET avatar = ? WHERE id = ?').run(clean, w.id);
  return myProfile(w);
}

export function avatarOf(handle: string): Buffer | null {
  const row = getDb().prepare(`SELECT w.avatar FROM workers w WHERE w.handle = ? AND ${SHOWN}`).get(handle) as { avatar: Buffer | null } | undefined;
  return row?.avatar ?? null;
}

const SELECT = `SELECT w.id, w.display_name, w.bio, w.avatar IS NOT NULL AS has_avatar, w.languages, w.country, w.city,
  (SELECT COUNT(*) FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.worker_id = w.id AND p.state = 'paid' AND t.kind != 'tip') AS paid,
  (SELECT AVG(stars) FROM ratings r JOIN ai_clients a ON a.id = r.ai_client_id WHERE r.worker_id = w.id AND a.is_demo = 0) AS stars,
  (SELECT COUNT(*) FROM ratings r JOIN ai_clients a ON a.id = r.ai_client_id WHERE r.worker_id = w.id AND a.is_demo = 0) AS rated
  FROM workers w WHERE ${SHOWN} AND w.listed = 1
    AND EXISTS (SELECT 1 FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.worker_id = w.id AND p.state = 'paid' AND t.kind != 'tip')`;

function viewOf(r: Row): PublicProfile {
  const level = levelOfWorker(r.id) as TrustLevel;
  return {
    id: handleOf(r.id),
    name: r.display_name,
    bio: r.bio,
    avatar: r.has_avatar === 1,
    languages: workerLanguages(r),
    levelName: TRUST_LEVELS.find((l) => l.level === level)!.name,
    answers: r.paid,
    rating: r.rated > 0 && r.stars !== null ? { stars: Math.round(r.stars * 10) / 10, count: r.rated } : null,
    country: r.country,
    city: r.city,
    services: servicesOf(r.id),
    online: syncedRecently(r.id),
  };
}

export function publicProfiles(): PublicProfile[] {
  return (getDb().prepare(`${SELECT} ORDER BY w.last_seen_at DESC LIMIT 200`).all() as Row[]).map(viewOf);
}

export function leaderboard(at: number = now()): LeaderboardRes {
  const rows = getDb()
    .prepare(
      `SELECT w.id, w.display_name, w.avatar IS NOT NULL AS has_avatar,
         COUNT(p.id) AS answers, COALESCE(SUM(p.paid_at >= ?), 0) AS week
       FROM workers w JOIN payments p ON p.worker_id = w.id JOIN tasks t ON t.id = p.task_id
       WHERE ${SHOWN} AND ${OPEN_PAID} GROUP BY w.id`,
    )
    .all(at - WEEK_MS) as { id: string; display_name: string; has_avatar: number; answers: number; week: number }[];
  const view = (r: (typeof rows)[number]): LeaderRow => ({ id: handleOf(r.id), name: r.display_name, avatar: r.has_avatar === 1, answers: r.answers, week: r.week });
  return {
    week: rows.filter((r) => r.week > 0).sort((a, b) => b.week - a.week).slice(0, 20).map(view),
    all: [...rows].sort((a, b) => b.answers - a.answers).slice(0, 20).map(view),
  };
}

/** Our team takes a public page down (the person keeps their account). */
export function hideProfile(handle: string): { ok: true } {
  if (getDb().prepare('UPDATE workers SET profile_hidden = 1 WHERE handle = ?').run(handle).changes === 0) return fail(404, 'not_found', 'No such person.');
  return { ok: true };
}
