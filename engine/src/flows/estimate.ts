// "How fast will a person answer?" Shown before and when an AI asks: how many people are online now,
// and the usual time from asking to a passed answer, from real answers in the last 24 hours.
//
// The usual time is what an AI really waits: to the first passed answer by anyone, our demo worker included
// (it answers only when nobody else took a question for a while: ops/demo-worker.mjs, DEMO_DELAY_S). Leaving
// those out would hide exactly the slow ones. `byPerson` says how many of them a real person answered first.
// With too few answers the usual time is null: the page says "not enough answers yet" rather than guess.
// The public route keeps results for a few seconds (cachedAskEstimate): each call reads the whole window.
import { ANSWER_TYPES, type AnswerType, type AskEstimate } from '../contract.ts';
import { syncedRecently } from '../accounts/presence.ts';
import { getDb, now } from '../db.ts';
import { median } from '../judge/summary.ts';

/** Real answers needed before a usual time is shown. */
export const MIN_SAMPLE = 3;
const WINDOW_MS = 24 * 3_600_000;

/** People who could take an AI question this minute: passed the test, not blocked, pay line ready, page open. */
function onlineNow(at: number): { people: number; demo: boolean } {
  const rows = getDb()
    .prepare("SELECT id, is_demo FROM workers WHERE test_state = 'passed' AND blocked = 0 AND channel_state = 'ready'")
    .all() as { id: string; is_demo: number }[];
  let people = 0;
  let demo = false;
  for (const w of rows) {
    if (!syncedRecently(w.id, at)) continue;
    if (w.is_demo === 1) demo = true;
    else people += 1;
  }
  return { people, demo };
}

/** From asking to the first passed answer (anyone), per AI question in the window, sorted; and how many a person answered first. */
function waitTimes(type: AnswerType | null, at: number): { times: number[]; byPerson: number } {
  const rows = getDb()
    .prepare(
      `SELECT t.id, t.created_at, a.submitted_at, w.is_demo
       FROM tasks t
       JOIN answers a ON a.task_id = t.id AND a.check_state = 'passed' AND a.submitted_at IS NOT NULL
       JOIN workers w ON w.id = a.worker_id
       WHERE t.kind = 'ai' AND t.created_at >= ? ${type ? 'AND t.answer_type = ?' : ''}
       ORDER BY t.id, a.submitted_at, a.id`,
    )
    .all(...(type ? [at - WINDOW_MS, type] : [at - WINDOW_MS])) as { id: string; created_at: number; submitted_at: number; is_demo: number }[];
  const times: number[] = [];
  let byPerson = 0;
  let last: string | null = null;
  for (const r of rows) {
    if (r.id === last) continue; // only the first passed answer of each question
    last = r.id;
    const ms = r.submitted_at - r.created_at;
    if (!Number.isFinite(ms) || ms < 0) continue;
    times.push(ms);
    if (r.is_demo === 0) byPerson += 1;
  }
  return { times: times.sort((a, b) => a - b), byPerson };
}

/** The estimate for one kind of question, or for any kind when `type` is null. */
export function askEstimate(type: AnswerType | null, at: number = now()): AskEstimate {
  const online = onlineNow(at);
  const { times, byPerson } = waitTimes(type, at);
  const usual = times.length >= MIN_SAMPLE ? median(times) : null;
  return {
    answerType: type,
    peopleOnline: online.people,
    demoOnline: online.demo,
    usualMs: usual,
    sample: times.length,
    byPerson,
    windowHours: WINDOW_MS / 3_600_000,
  };
}

const CACHE_MS = 5_000;
const cache = new Map<string, { at: number; value: AskEstimate }>();
/**
 * For the public route: the same answer for a few seconds, so calling it in a loop costs us little.
 * The ask itself always uses a fresh askEstimate().
 */
export function cachedAskEstimate(type: AnswerType | null, at: number = now()): AskEstimate {
  const key = type ?? '*';
  const kept = cache.get(key);
  if (kept && at >= kept.at && at - kept.at < CACHE_MS) return kept.value;
  const value = askEstimate(type, at);
  cache.set(key, { at, value });
  return value;
}

export const isAnswerTypeParam = (v: string | undefined): v is AnswerType => v !== undefined && (ANSWER_TYPES as readonly string[]).includes(v);
