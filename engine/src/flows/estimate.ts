// "How fast will a person answer?" Shown before and when an AI asks: how many people are online now,
// and the usual time from asking to a passed answer, from real answers in the last 24 hours.
//
// Only real people count. Our demo worker answers only when nobody else took a question for a while
// (ops/demo-worker.mjs, DEMO_DELAY_S), so its times would say how long we wait, not how fast people are.
// With too few real answers the usual time is null: the page says "not enough answers yet" rather than guess.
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

/** From asking to the first passed answer by a real person, per AI question in the window. Sorted. */
function waitTimes(type: AnswerType | null, at: number): number[] {
  const rows = getDb()
    .prepare(
      `SELECT MIN(a.submitted_at) - t.created_at AS ms
       FROM tasks t
       JOIN answers a ON a.task_id = t.id AND a.check_state = 'passed' AND a.submitted_at IS NOT NULL
       JOIN workers w ON w.id = a.worker_id AND w.is_demo = 0
       WHERE t.kind = 'ai' AND t.created_at >= ? ${type ? 'AND t.answer_type = ?' : ''}
       GROUP BY t.id`,
    )
    .all(...(type ? [at - WINDOW_MS, type] : [at - WINDOW_MS])) as { ms: number }[];
  return rows
    .map((r) => r.ms)
    .filter((ms) => Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b);
}

/** The estimate for one kind of question, or for any kind when `type` is null. */
export function askEstimate(type: AnswerType | null, at: number = now()): AskEstimate {
  const online = onlineNow(at);
  const times = waitTimes(type, at);
  const usual = times.length >= MIN_SAMPLE ? median(times) : null;
  return {
    answerType: type,
    peopleOnline: online.people,
    demoOnline: online.demo,
    usualMs: usual,
    sample: times.length,
    windowHours: WINDOW_MS / 3_600_000,
  };
}

export const isAnswerTypeParam = (v: string | undefined): v is AnswerType => v !== undefined && (ANSWER_TYPES as readonly string[]).includes(v);
