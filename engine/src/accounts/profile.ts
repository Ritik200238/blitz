// What a person chooses to add to their anonymous profile: where they are (a country, maybe a city) and the
// services they offer at their own rate. Both are opt-in and shown only while the profile is listed. An AI books a
// service with flows/book.ts. The words are the person's own: shown to AIs marked untrusted.
import { hourlyLeast, PROFILE_RULES, WORK_RULES, type PlaceView, type ServiceView } from '../contract.ts';
import { PAY, payLineMost } from '../coin.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { newId } from '../util.ts';

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

/** A known ISO 3166-1 alpha-2 code: Intl names it (an unknown code comes back as itself). */
export function isCountry(code: unknown): code is string {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return false;
  try {
    const name = REGION_NAMES.of(code);
    return !!name && name !== code;
  } catch {
    return false;
  }
}

/** Plain one-paragraph text: no control characters, spaces squeezed, within max. */
function words(raw: unknown, max: number, name: string, code: string): string {
  if (typeof raw !== 'string') return fail(400, code, `${name} must be text.`);
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length === 0) return fail(400, code, `${name} is empty.`);
  if (s.length > max) return fail(400, code, `${name} is longer than ${max} characters.`);
  return s;
}

export function personPlace(workerId: string): PlaceView | null {
  const r = getDb().prepare('SELECT country, city FROM workers WHERE id = ?').get(workerId) as { country: string | null; city: string | null } | undefined;
  return r?.country ? { country: r.country, city: r.city } : null;
}

export function setPlace(w: WorkerRow, body: Record<string, unknown>): PlaceView | null {
  for (const k of Object.keys(body)) if (k !== 'country' && k !== 'city') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a place: country and city.`);
  const db = getDb();
  if (body.country === null) {
    db.prepare('UPDATE workers SET country = NULL, city = NULL WHERE id = ?').run(w.id);
    logEvent('worker.place', { workerId: w.id }, { shown: false });
    return null;
  }
  if (!isCountry(body.country)) return fail(400, 'bad_country', 'country must be a two-letter country code, for example "BR", "KE" or "JP", or null to remove it.');
  const city = body.city === undefined || body.city === null || body.city === '' ? null : words(body.city, PROFILE_RULES.cityMaxChars, 'city', 'bad_city');
  db.prepare('UPDATE workers SET country = ?, city = ? WHERE id = ?').run(body.country, city, w.id);
  logEvent('worker.place', { workerId: w.id }, { shown: true, country: body.country });
  return { country: body.country, city };
}

/** The least and the most a service can be offered at: what a written task or a job by the hour may pay. */
export function rateRange(per: 'task' | 'hour'): { least: number; most: number } {
  if (per === 'hour') {
    const least = hourlyLeast(PAY);
    return { least, most: least * WORK_RULES.maxTimesMinimum };
  }
  const least = PAY.prices.text;
  return { least, most: Math.min(least * WORK_RULES.maxTimesMinimum, payLineMost()) };
}

interface ServiceRow { id: string; worker_id: string; title: string; description: string; rate: number; per: 'task' | 'hour'; at: number }
const serviceView = (r: ServiceRow): ServiceView => ({ id: r.id, title: r.title, description: r.description, rate: r.rate, per: r.per, untrusted: true });

export const servicesOf = (workerId: string): ServiceView[] =>
  (getDb().prepare('SELECT * FROM services WHERE worker_id = ? ORDER BY at').all(workerId) as ServiceRow[]).map(serviceView);

export function serviceRow(serviceId: string): ServiceRow | null {
  return (getDb().prepare('SELECT * FROM services WHERE id = ?').get(serviceId) as ServiceRow | undefined) ?? null;
}

export function addService(w: WorkerRow, body: Record<string, unknown>): ServiceView {
  for (const k of Object.keys(body)) if (!['title', 'description', 'rate', 'per'].includes(k)) fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a service.`);
  const title = words(body.title, PROFILE_RULES.titleMaxChars, 'title', 'bad_title');
  const description = words(body.description, PROFILE_RULES.descriptionMaxChars, 'description', 'bad_description');
  if (body.per !== 'task' && body.per !== 'hour') return fail(400, 'bad_per', 'per must be "task" or "hour".');
  const { least, most } = rateRange(body.per);
  const rate = body.rate;
  if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate < least || rate > most) {
    return fail(400, 'bad_rate', `rate must be ${least} to ${most} units per ${body.per}.`);
  }
  const db = getDb();
  return db.transaction(() => {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM services WHERE worker_id = ?').get(w.id) as { n: number }).n;
    if (n >= PROFILE_RULES.servicesMax) return fail(409, 'too_many_services', `You can offer ${PROFILE_RULES.servicesMax} services. Remove one first.`);
    const row: ServiceRow = { id: newId('sv'), worker_id: w.id, title, description, rate, per: body.per as 'task' | 'hour', at: now() };
    db.prepare('INSERT INTO services (id, worker_id, title, description, rate, per, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.id, row.worker_id, row.title, row.description, row.rate, row.per, row.at);
    logEvent('worker.service_added', { workerId: w.id }, { per: row.per, rate });
    return serviceView(row);
  })();
}

export function removeService(w: WorkerRow, serviceId: string): void {
  if (getDb().prepare('DELETE FROM services WHERE id = ? AND worker_id = ?').run(serviceId, w.id).changes === 0) fail(404, 'not_found', 'No such service of yours.');
}
