// A job that runs again by itself (a site test every day, a shelf check every week): POST /api/ask with a job and
// repeat: { everyDays, monthlyMax? }. Each run is a fresh copy of the same request, held from the balance when it is
// posted, under the key's own limits, like any job. monthlyMax caps what the series holds in any 30 days (the first
// run included): a run that would pass it is skipped and tried again a day later. The AI hears job.repeated or
// job.repeat_skipped, and stops the series with DELETE /api/ask/:id/repeat.
import { HTTPException } from 'hono/http-exception';
import { REPEAT_RULES, type AskRes, type RepeatReq, type RepeatView } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, isPaused } from '../session.ts';
import { createAsk, parseAskReq, previewAsk, type AskInput } from './ask.ts';
import { emitEvent } from './events-feed.ts';

const DAY = 24 * 3_600_000;
const WINDOW = 30 * DAY;

interface SeriesRow { id: string; ai_client_id: string; key_id: string | null; every_days: number; monthly_max: number | null; body: string; next_at: number; stopped_at: number | null; last_skip: string | null; skips: number }

/** A series that could not post this many days running is stopped (a key no longer prepaid, a person now blocked, ...). */
export const MAX_SKIPS = 7;

/** Takes repeat out of a POST /api/ask body and checks it. The rest goes to parseAskReq as usual. */
export function takeRepeat(body: unknown): { body: unknown; repeat: RepeatReq | null } {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !('repeat' in body)) return { body, repeat: null };
  const { repeat, ...rest } = body as Record<string, unknown>;
  if (repeat === null || typeof repeat !== 'object' || Array.isArray(repeat)) return fail(400, 'bad_repeat', 'repeat must be { everyDays, monthlyMax? }.');
  const r = repeat as Record<string, unknown>;
  for (const k of Object.keys(r)) if (k !== 'everyDays' && k !== 'monthlyMax') fail(400, 'bad_repeat', `"${k.slice(0, 40)}" is not part of repeat: everyDays, monthlyMax.`);
  const { min, max } = REPEAT_RULES.everyDays;
  if (typeof r.everyDays !== 'number' || !Number.isSafeInteger(r.everyDays) || r.everyDays < min || r.everyDays > max) fail(400, 'bad_repeat', `repeat.everyDays must be a whole number from ${min} to ${max}.`);
  if (r.monthlyMax !== undefined && (typeof r.monthlyMax !== 'number' || !Number.isSafeInteger(r.monthlyMax) || r.monthlyMax < 1)) fail(400, 'bad_repeat', 'repeat.monthlyMax must be a whole number of units above 0.');
  return { body: rest, repeat: { everyDays: r.everyDays as number, ...(r.monthlyMax !== undefined ? { monthlyMax: r.monthlyMax as number } : {}) } };
}

/** Before posting the first run: repeat is for jobs, and the cap must fit at least one run. */
export function checkRepeat(input: AskInput, repeat: RepeatReq): void {
  if (!input.job || input.answerType !== 'text') fail(400, 'bad_repeat', 'repeat is for jobs: send it with a job (answerType "text").');
  const held = previewAsk(input).job?.held ?? 0;
  if (repeat.monthlyMax !== undefined && repeat.monthlyMax < held) fail(400, 'bad_repeat', `repeat.monthlyMax is less than one run holds (${held} units).`);
}

/** After the first run is posted: the series starts with it. body is the request as sent, without repeat. */
export function startSeries(aiClientId: string, first: AskRes, repeat: RepeatReq, body: unknown, keyId: string | null = null): void {
  const { idempotencyKey: _k, dryRun: _d, ...rest } = body as Record<string, unknown>;
  const db = getDb();
  const at = now();
  db.transaction(() => {
    db.prepare('INSERT INTO job_series (id, ai_client_id, key_id, every_days, monthly_max, body, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      first.taskId,
      aiClientId,
      keyId,
      repeat.everyDays,
      repeat.monthlyMax ?? null,
      JSON.stringify(rest),
      at + repeat.everyDays * DAY,
      at,
    );
    db.prepare('UPDATE tasks SET series_id = ? WHERE id = ?').run(first.taskId, first.taskId);
  })();
}

const heldIn = (seriesId: string, at: number): number =>
  (getDb().prepare('SELECT COALESCE(SUM(hold_total), 0) AS n FROM tasks WHERE series_id = ? AND created_at > ?').get(seriesId, at - WINDOW) as { n: number }).n;
const lastRun = (seriesId: string): string =>
  (getDb().prepare('SELECT id FROM tasks WHERE series_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(seriesId) as { id: string }).id;

async function refusal(e: unknown): Promise<string> {
  if (e instanceof HTTPException) {
    const j = (await e.getResponse().json().catch(() => ({}))) as { error?: string };
    return j.error ?? `http_${e.status}`;
  }
  return 'failed';
}

/** Posts every run that is due. Run by the ticker. */
export async function repeatStep(at: number = now()): Promise<number> {
  if (isPaused()) return 0;
  const db = getDb();
  const due = db.prepare('SELECT * FROM job_series WHERE stopped_at IS NULL AND next_at <= ? ORDER BY next_at LIMIT 50').all(at) as SeriesRow[];
  let posted = 0;
  for (const s of due) {
    const skip = (why: string, stop = false) => {
      const end = stop || s.skips + 1 >= MAX_SKIPS;
      db.prepare('UPDATE job_series SET next_at = ?, last_skip = ?, skips = skips + 1, stopped_at = CASE WHEN ? THEN ? ELSE stopped_at END WHERE id = ?').run(at + DAY, why, end ? 1 : 0, at, s.id);
      emitEvent(s.ai_client_id, 'job.repeat_skipped', lastRun(s.id));
      logEvent('job.repeat_skipped', { taskId: s.id }, { why, stopped: end });
    };
    // Posted by an extra key that was since switched off: that key's series end with it.
    if (s.key_id && !(db.prepare('SELECT 1 FROM ai_keys WHERE id = ? AND revoked_at IS NULL').get(s.key_id))) {
      skip('key_revoked', true);
      continue;
    }
    let input: AskInput;
    try {
      input = parseAskReq(JSON.parse(s.body));
    } catch (e) {
      skip(await refusal(e));
      continue;
    }
    const held = previewAsk(input).job?.held ?? 0;
    if (s.monthly_max !== null && heldIn(s.id, at) + held > s.monthly_max) {
      skip('monthly_max');
      continue;
    }
    // Stopped while this step was waiting on an earlier one: no run. (No await from here to the write.)
    if ((db.prepare('SELECT stopped_at FROM job_series WHERE id = ?').get(s.id) as { stopped_at: number | null }).stopped_at !== null) continue;
    try {
      const run = createAsk(s.ai_client_id, input);
      if (s.key_id) db.prepare('UPDATE tasks SET key_id = ? WHERE id = ?').run(s.key_id, run.taskId);
      // Whole periods from the last due time, so a series late by days (engine down, platform paused) posts once, not twice.
      let next = s.next_at + s.every_days * DAY;
      while (next <= at) next += s.every_days * DAY;
      db.transaction(() => {
        db.prepare('UPDATE tasks SET series_id = ? WHERE id = ?').run(s.id, run.taskId);
        db.prepare('UPDATE job_series SET next_at = ?, last_skip = NULL, skips = 0 WHERE id = ?').run(next, s.id);
      })();
      emitEvent(s.ai_client_id, 'job.repeated', run.taskId);
      logEvent('job.repeated', { taskId: run.taskId }, { series: s.id });
      posted += 1;
    } catch (e) {
      skip(await refusal(e));
    }
  }
  return posted;
}

function seriesOf(aiClientId: string, taskId: string): SeriesRow | null {
  const t = getDb().prepare('SELECT series_id, ai_client_id FROM tasks WHERE id = ?').get(taskId) as { series_id: string | null; ai_client_id: string | null } | undefined;
  if (!t || t.ai_client_id !== aiClientId || !t.series_id) return null;
  return (getDb().prepare('SELECT * FROM job_series WHERE id = ?').get(t.series_id) as SeriesRow | undefined) ?? null;
}

export function repeatView(aiClientId: string, taskId: string, at: number = now()): RepeatView | null {
  const s = seriesOf(aiClientId, taskId);
  if (!s) return null;
  return {
    seriesId: s.id,
    everyDays: s.every_days,
    monthlyMax: s.monthly_max,
    heldLast30Days: heldIn(s.id, at),
    nextAt: s.stopped_at === null ? s.next_at : null,
    stopped: s.stopped_at !== null,
    lastSkip: s.last_skip,
  };
}

/** Stops every series an extra key started (it was switched off): returns how many. */
export function stopSeriesOfKey(keyId: string): number {
  return getDb().prepare('UPDATE job_series SET stopped_at = ?, last_skip = ? WHERE key_id = ? AND stopped_at IS NULL').run(now(), 'key_revoked', keyId).changes;
}

/** Stops the series (from any of its runs). Runs already posted carry on. */
export function stopSeries(aiClientId: string, taskId: string): RepeatView {
  const s = seriesOf(aiClientId, taskId);
  if (!s) return fail(404, 'not_found', 'That job does not repeat.');
  getDb().prepare('UPDATE job_series SET stopped_at = ? WHERE id = ? AND stopped_at IS NULL').run(now(), s.id);
  return repeatView(aiClientId, taskId)!;
}
