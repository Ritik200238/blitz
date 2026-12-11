// The languages a worker speaks. Tasks for one language (contract.ts LANGUAGES) are shown only to people who
// listed it. Self-declared on purpose: no test can prove fluency in a minute, so honesty comes from agreement
// between several speakers and from the hidden checks, as for every other task.
import { LANGUAGES, MAX_WORKER_LANGUAGES, type LanguageCode, type WorkerView } from '../contract.ts';
import { getDb } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, type WorkerRow } from '../session.ts';
import { workerView } from './views.ts';

export function setLanguages(w: WorkerRow, body: Record<string, unknown>): WorkerView {
  const raw = body.languages;
  if (!Array.isArray(raw)) return fail(400, 'bad_languages', 'Send languages as a list, for example ["es", "sw"].');
  const list: LanguageCode[] = [];
  for (const x of raw) {
    if (typeof x !== 'string' || !Object.hasOwn(LANGUAGES, x)) return fail(400, 'bad_languages', 'One of these is not a language we list.');
    if (!list.includes(x as LanguageCode)) list.push(x as LanguageCode);
  }
  if (list.length > MAX_WORKER_LANGUAGES) return fail(400, 'bad_languages', `Pick at most ${MAX_WORKER_LANGUAGES} languages.`);
  const json = JSON.stringify(list);
  getDb().prepare('UPDATE workers SET languages = ? WHERE id = ?').run(json, w.id);
  logEvent('worker.languages', { workerId: w.id }, { languages: list });
  return workerView({ ...w, languages: json });
}
