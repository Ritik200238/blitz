// A results page the asker can send to anyone: the question, the answers that were paid for, the reasons people
// gave. No names, no handles, no receipts. The link is a long random token and can be switched off.
import { randomBytes } from 'node:crypto';
import type { AnswerType, AnswerValue, ReportRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { fail } from '../session.ts';
import { myQuestions } from './my-questions.ts';

export function shareReport(aiClientId: string, taskId: string, siteUrl: string): { token: string; url: string } {
  const db = getDb();
  const t = db.prepare("SELECT answer_type FROM tasks WHERE id = ? AND ai_client_id = ? AND kind = 'ai'").get(taskId, aiClientId) as { answer_type: string } | undefined;
  if (!t) return fail(404, 'not_found', 'No such question.');
  if (t.answer_type === 'text') return fail(409, 'not_open', 'Written work has no results page: read the pieces with GET /api/ask/:id/work.');
  const old = db.prepare('SELECT token FROM report_links WHERE task_id = ? AND revoked_at IS NULL').get(taskId) as { token: string } | undefined;
  const token = old?.token ?? randomBytes(18).toString('base64url');
  if (!old) db.prepare('INSERT INTO report_links (token, task_id, created_at) VALUES (?, ?, ?)').run(token, taskId, now());
  return { token, url: `${siteUrl.replace(/\/+$/, '')}/report/${token}` };
}

export function unshareReport(aiClientId: string, taskId: string): { ok: true } {
  const done = getDb()
    .prepare("UPDATE report_links SET revoked_at = ? WHERE task_id = ? AND revoked_at IS NULL AND task_id IN (SELECT id FROM tasks WHERE ai_client_id = ?)")
    .run(now(), taskId, aiClientId);
  if (done.changes === 0) return fail(404, 'not_found', 'That question has no open link.');
  return { ok: true };
}

export function reportByToken(token: string): ReportRes | null {
  const db = getDb();
  if (!/^[A-Za-z0-9_-]{24}$/.test(token)) return null;
  const link = db
    .prepare('SELECT t.id, t.ai_client_id FROM report_links l JOIN tasks t ON t.id = l.task_id WHERE l.token = ? AND l.revoked_at IS NULL AND COALESCE(t.hidden, 0) = 0')
    .get(token) as { id: string; ai_client_id: string } | undefined;
  if (!link) return null;
  const q = myQuestions(link.ai_client_id, link.id)[0];
  if (!q) return null;
  const demoOf = db.prepare('SELECT w.is_demo FROM payments p JOIN workers w ON w.id = p.worker_id WHERE p.id = ?');
  return {
    question: q.question,
    context: q.context,
    answerType: q.answerType as AnswerType,
    format: q.format,
    glance: q.glance,
    options: q.options,
    image: q.image,
    optionImages: q.optionImages,
    answers: q.answers as AnswerValue[],
    reasons: q.reasons ?? [],
    demo: q.receipts.map((id) => (demoOf.get(id) as { is_demo: number } | undefined)?.is_demo === 1),
    confidence: q.confidence,
    done: q.state !== 'open' && q.state !== 'answered',
    createdAt: q.createdAt,
  };
}
