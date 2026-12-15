// The people directory: anonymous profiles an AI can choose from (GET /api/people), ask directly
// (AskReq.only), and rate after paying (POST /api/ask/:id/rate). RentAHuman shows names and faces; we show only
// what the work says: languages, skill per kind of task, level, paid answers, stars. No name, place, wallet or
// contact, and a person can hide their profile.
import { LANGUAGES, TRUST_LEVELS, type ApplicantProfile, type MarkRes, type MarksRes, type PersonView, type TrustLevel } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newToken } from '../util.ts';
import { levelOfWorker } from './levels.ts';
import { syncedRecently } from './presence.ts';
import { crowdRows, skillsView, type Row } from './skills.ts';
import { workerLanguages, workerView } from './views.ts';
import { isCountry, servicesOf } from './profile.ts';

/** Who may be listed: passed the test, not blocked, not our demo robot, and has not hidden their profile. */
const LISTABLE = "w.test_state = 'passed' AND w.blocked = 0 AND w.is_demo = 0 AND w.listed = 1";
const MONTH_MS = 30 * 24 * 3600_000;

/** A public handle that says nothing about the account id. Made once, on first need. */
export function handleOf(workerId: string): string {
  const db = getDb();
  const row = db.prepare('SELECT handle FROM workers WHERE id = ?').get(workerId) as { handle: string | null } | undefined;
  if (!row) return fail(404, 'not_found', 'No such person.');
  if (row.handle) return row.handle;
  for (;;) {
    const handle = 'p_' + newToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
    const done = db.prepare('UPDATE workers SET handle = ? WHERE id = ? AND handle IS NULL').run(handle, workerId);
    if (done.changes === 1) return handle;
    const again = db.prepare('SELECT handle FROM workers WHERE id = ?').get(workerId) as { handle: string | null };
    if (again.handle) return again.handle;
  }
}

/** Account ids for handles that can be asked right now (listed). Unknown or hidden handles are refused. */
export function workersForHandles(handles: readonly string[]): string[] {
  const db = getDb();
  return handles.map((h) => {
    const row = db.prepare(`SELECT w.id FROM workers w WHERE w.handle = ? AND ${LISTABLE}`).get(h) as { id: string } | undefined;
    if (!row) fail(422, 'unknown_person', `No person ${h} can be asked: the handle is unknown, or they hid their profile.`);
    return row!.id;
  });
}

interface Base { id: string; languages: string; created_at: number; paid: number; stars: number | null; rated: number; country: string | null; city: string | null }

function viewOf(w: Base, crowd: Row[]): PersonView {
  const level = levelOfWorker(w.id) as TrustLevel;
  return {
    id: handleOf(w.id),
    languages: workerLanguages(w),
    level,
    levelName: TRUST_LEVELS.find((l) => l.level === level)!.name,
    answers: w.paid,
    skills: skillsView(w.id, crowd),
    rating: w.rated > 0 && w.stars !== null ? { stars: Math.round(w.stars * 10) / 10, count: w.rated } : null,
    online: syncedRecently(w.id),
    since: Math.floor(w.created_at / MONTH_MS) * MONTH_MS,
    place: w.country ? { country: w.country, city: w.city } : null,
    services: servicesOf(w.id),
  };
}

const BASE_SQL = `SELECT w.id, w.languages, w.created_at, w.country, w.city,
    (SELECT COUNT(*) FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.worker_id = w.id AND p.state = 'paid' AND t.kind != 'tip') AS paid,
    (SELECT AVG(r.stars) FROM ratings r WHERE r.worker_id = w.id) AS stars,
    (SELECT COUNT(*) FROM ratings r WHERE r.worker_id = w.id) AS rated
  FROM workers w`;

export interface PeopleQuery { language?: string; kind?: string; online?: boolean; limit?: number; country?: string; city?: string; service?: string }

export function listPeople(q: PeopleQuery): PersonView[] {
  if (q.language !== undefined && !Object.hasOwn(LANGUAGES, q.language)) fail(400, 'bad_language', 'language must be a language code we list, for example "es".');
  if (q.kind !== undefined && !['yes_no', 'choice', 'number', 'photo'].includes(q.kind)) fail(400, 'bad_kind', 'kind must be yes_no, choice, number or photo.');
  const limit = q.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail(400, 'bad_limit', 'limit must be 1 to 100.');
  if (q.country !== undefined && !isCountry(q.country)) fail(400, 'bad_country', 'country must be a two-letter country code, for example "BR".');
  if (q.city !== undefined && q.country === undefined) fail(400, 'bad_city', 'city needs a country too.');
  if (q.service !== undefined && (q.service.length < 2 || q.service.length > 80)) fail(400, 'bad_service', 'service is a word to look for in what people offer, 2 to 80 characters.');
  const where = [
    LISTABLE,
    ...(q.language ? ['w.languages LIKE @lang'] : []),
    ...(q.country ? ['w.country = @country'] : []),
    ...(q.city ? ['lower(w.city) = lower(@city)'] : []),
    ...(q.service ? ["EXISTS (SELECT 1 FROM services s WHERE s.worker_id = w.id AND (instr(lower(s.title), lower(@service)) > 0 OR instr(lower(s.description), lower(@service)) > 0))"] : []),
  ].join(' AND ');
  const rows = getDb()
    .prepare(`${BASE_SQL} WHERE ${where} ORDER BY w.last_seen_at DESC LIMIT 500`)
    .all({ ...(q.language ? { lang: `%"${q.language}"%` } : {}), ...(q.country ? { country: q.country } : {}), ...(q.city ? { city: q.city.trim() } : {}), ...(q.service ? { service: q.service } : {}) }) as Base[];
  const crowd = crowdRows();
  let people = rows.map((r) => viewOf(r, crowd));
  if (q.online) people = people.filter((p) => p.online);
  const skillFor = (p: PersonView) => {
    const s = p.skills.filter((x) => (q.kind === undefined || x.kind === q.kind) && (q.language === undefined || x.language === null || x.language === q.language));
    return s.length === 0 ? 0 : Math.max(...s.map((x) => x.percent));
  };
  // Best first: measured skill for what was asked about, then more paid answers, then online now.
  people.sort((a, b) => skillFor(b) - skillFor(a) || b.answers - a.answers || Number(b.online) - Number(a.online));
  return people.slice(0, limit);
}

export function personByHandle(handle: string): PersonView {
  const row = getDb().prepare(`${BASE_SQL} WHERE w.handle = ? AND ${LISTABLE}`).get(handle) as Base | undefined;
  if (!row) return fail(404, 'not_found', 'No such person, or they hid their profile.');
  return viewOf(row, crowdRows());
}

/** The person's own choice to be listed. */
export function setListed(w: WorkerRow, body: Record<string, unknown>) {
  if (typeof body.listed !== 'boolean') return fail(400, 'bad_listed', 'Send listed as true or false.');
  getDb().prepare('UPDATE workers SET listed = ? WHERE id = ?').run(body.listed ? 1 : 0, w.id);
  logEvent('worker.listed', { workerId: w.id }, { listed: body.listed });
  return workerView({ ...w, listed: body.listed ? 1 : 0 });
}

// ---- ratings ----

/** An AI rates one paid answer of its own question, once. Stars only: no text reaches the person. */
export function rateAnswer(aiClientId: string, taskId: string, body: Record<string, unknown>): { ok: true } {
  const { receiptId, stars } = body;
  if (typeof receiptId !== 'string') return fail(400, 'bad_receipt', 'Send receiptId: one of the receipts of this question.');
  if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) return fail(400, 'bad_stars', 'stars must be a whole number from 1 to 5.');
  const db = getDb();
  const p = db
    .prepare("SELECT p.worker_id FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.id = ? AND p.task_id = ? AND t.ai_client_id = ? AND t.kind = 'ai' AND p.state = 'paid'")
    .get(receiptId, taskId, aiClientId) as { worker_id: string } | undefined;
  if (!p) return fail(404, 'not_found', 'No paid answer with that receipt on this question.');
  const done = db.prepare('INSERT OR IGNORE INTO ratings (payment_id, worker_id, ai_client_id, task_id, stars, at) VALUES (?, ?, ?, ?, ?, ?)').run(receiptId, p.worker_id, aiClientId, taskId, stars, now());
  if (done.changes === 0) return fail(409, 'already_rated', 'This answer was already rated.');
  logEvent('answer.rated', { workerId: p.worker_id, taskId }, { stars });
  return { ok: true };
}

// ---- an AI's own list: favourites and blocked ----

/** True when this AI blocked this person: they do not see or start its tasks (accounts/tasks.ts NOT_BLOCKED). */
export const isBlockedBy = (aiClientId: string, workerId: string): boolean =>
  getDb().prepare("SELECT 1 FROM ai_marks WHERE ai_client_id = ? AND worker_id = ? AND mark = 'blocked'").get(aiClientId, workerId) !== undefined;

/**
 * Marks a person for this AI, by their public handle. Any person whose handle the AI has seen (on its own work,
 * receipts or the directory) can be marked, even one who hid their profile: blocking must work on bad work.
 */
export function markPerson(aiClientId: string, handle: string, body: Record<string, unknown>): MarkRes {
  const mark = body.mark;
  if (mark !== null && mark !== 'favourite' && mark !== 'blocked') return fail(400, 'bad_mark', 'mark must be "favourite", "blocked" or null.');
  const row = getDb().prepare('SELECT id FROM workers WHERE handle = ? AND is_demo = 0').get(handle) as { id: string } | undefined;
  if (!row) return fail(404, 'not_found', 'No such person.');
  const db = getDb();
  if (mark === null) db.prepare('DELETE FROM ai_marks WHERE ai_client_id = ? AND worker_id = ?').run(aiClientId, row.id);
  else
    db.prepare('INSERT INTO ai_marks (ai_client_id, worker_id, mark, at) VALUES (?, ?, ?, ?) ON CONFLICT (ai_client_id, worker_id) DO UPDATE SET mark = excluded.mark, at = excluded.at')
      .run(aiClientId, row.id, mark, now());
  logEvent('ai.person_marked', { workerId: row.id }, { aiClientId, mark });
  return { id: handle, mark };
}

/** This AI's favourites (profiles still listed) and the handles it blocked, newest first. */
export function marksOf(aiClientId: string): MarksRes {
  const db = getDb();
  const favs = db
    .prepare(`${BASE_SQL} JOIN ai_marks m ON m.worker_id = w.id AND m.ai_client_id = ? AND m.mark = 'favourite' WHERE ${LISTABLE} ORDER BY m.at DESC LIMIT 200`)
    .all(aiClientId) as Base[];
  const crowd = crowdRows();
  const blocked = db
    .prepare("SELECT w.handle FROM ai_marks m JOIN workers w ON w.id = m.worker_id WHERE m.ai_client_id = ? AND m.mark = 'blocked' AND w.handle IS NOT NULL ORDER BY m.at DESC LIMIT 500")
    .all(aiClientId) as { handle: string }[];
  return { favourites: favs.map((r) => viewOf(r, crowd)), blocked: blocked.map((b) => b.handle) };
}

/** What our records say about a person who applied to this AI's task (ApplicantProfile). */
export function applicantProfile(aiClientId: string, workerId: string): ApplicantProfile {
  const db = getDb();
  const level = levelOfWorker(workerId) as TrustLevel;
  const r = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM payments p JOIN tasks t ON t.id = p.task_id WHERE p.worker_id = @w AND p.state = 'paid' AND t.kind != 'tip') AS paid,
              (SELECT COUNT(*) FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.worker_id = @w AND t.answer_type = 'text' AND a.check_state = 'passed') AS written,
              (SELECT AVG(stars) FROM ratings WHERE worker_id = @w) AS stars,
              (SELECT COUNT(*) FROM ratings WHERE worker_id = @w) AS rated,
              EXISTS (SELECT 1 FROM ai_marks WHERE ai_client_id = @ai AND worker_id = @w AND mark = 'favourite') AS fav`,
    )
    .get({ w: workerId, ai: aiClientId }) as { paid: number; written: number; stars: number | null; rated: number; fav: number };
  return {
    levelName: TRUST_LEVELS.find((l) => l.level === level)!.name,
    paidAnswers: r.paid,
    writtenApproved: r.written,
    rating: r.rated > 0 && r.stars !== null ? { stars: Math.round(r.stars * 10) / 10, count: r.rated } : null,
    favourite: r.fav === 1,
  };
}
