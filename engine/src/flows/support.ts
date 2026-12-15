// A problem sent to our team, by an AI key (POST /api/support) or a person (POST /api/worker/support). Stored for
// our team (GET /api/admin/support), never shown to anyone else. A few a day each, so it cannot be used to flood us.
import { SUPPORT_RULES, type SupportRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId } from '../util.ts';
import { shortText } from './jobs.ts';

const DAY_MS = 24 * 3_600_000;

export function fileReport(from: { aiClientId: string } | { workerId: string }, body: Record<string, unknown>): SupportRes {
  for (const k of Object.keys(body)) if (k !== 'message' && k !== 'taskId') fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a report: message and taskId.`);
  const message = shortText(body.message, SUPPORT_RULES.messageMaxChars, 'message', 'bad_message', false)!;
  if (body.taskId !== undefined && (typeof body.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.taskId))) fail(400, 'bad_task_id', 'taskId must be a task id.');
  const db = getDb();
  const [col, who] = 'aiClientId' in from ? (['ai_client_id', from.aiClientId] as const) : (['worker_id', from.workerId] as const);
  return db.transaction(() => {
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM support_reports WHERE ${col} = ? AND at > ?`).get(who, now() - DAY_MS) as { n: number }).n;
    if (n >= SUPPORT_RULES.perDay) return fail(429, 'too_many_reports', `That is ${SUPPORT_RULES.perDay} reports today. We read every one; please wait for an answer, or try again tomorrow.`);
    const r = { id: newId('sr'), at: now() };
    db.prepare(`INSERT INTO support_reports (id, ${col}, task_id, message, at) VALUES (?, ?, ?, ?, ?)`).run(r.id, who, (body.taskId as string | undefined) ?? null, message, r.at);
    logEvent('support.report', 'aiClientId' in from ? {} : { workerId: from.workerId }, { id: r.id, from: col === 'ai_client_id' ? 'ai' : 'person' });
    return r;
  })();
}

export interface AdminReport { id: string; from: 'ai' | 'person'; who: string; taskId: string | null; message: string; at: number; state: string }

export function openReports(): AdminReport[] {
  return (
    getDb().prepare("SELECT * FROM support_reports WHERE state = 'open' ORDER BY at DESC LIMIT 200").all() as {
      id: string; ai_client_id: string | null; worker_id: string | null; task_id: string | null; message: string; at: number; state: string;
    }[]
  ).map((r) => ({ id: r.id, from: r.ai_client_id ? 'ai' : 'person', who: (r.ai_client_id ?? r.worker_id)!, taskId: r.task_id, message: r.message, at: r.at, state: r.state }));
}

export function closeReport(id: string): { ok: true } {
  if (getDb().prepare("UPDATE support_reports SET state = 'closed' WHERE id = ? AND state = 'open'").run(id).changes === 0) fail(404, 'not_found', 'No open report with that id.');
  return { ok: true };
}
