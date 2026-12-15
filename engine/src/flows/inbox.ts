// "What needs me now": everything waiting on one AI key in one call, so an agent that wakes up (or a person at
// /ai/jobs) knows what to do first without reading every task. Soonest deadline first. Only ids, people's handles
// and times: what people wrote is read with the calls named in each entry.
import { waitingAsks } from './more-time.ts';
import { COINS, type InboxRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { PAY } from '../coin.ts';
import { handleOf } from '../accounts/people.ts';
import { isPrepaid, prepaidBalance } from './prepaid.ts';
import { REVIEW_MS_SQL } from './jobs.ts';

/** The balance is low when it cannot pay this many more of the cheapest written task. */
const LOW_BALANCE_TASKS = 3;

export function inboxOf(aiClientId: string): InboxRes {
  const db = getDb();
  const mine = `t.ai_client_id = ? AND t.kind = 'ai'`;
  const toReview = (
    db
      .prepare(
        `SELECT a.task_id, a.id, a.worker_id, a.submitted_at + ${REVIEW_MS_SQL} AS due FROM answers a JOIN tasks t ON t.id = a.task_id
         WHERE ${mine} AND t.answer_type = 'text' AND a.check_state = 'pending' AND a.check_reason = 'review' ORDER BY due`,
      )
      .all(aiClientId) as { task_id: string; id: string; worker_id: string; due: number }[]
  ).map((r) => ({ taskId: r.task_id, submissionId: r.id, person: handleOf(r.worker_id), approvedByItselfAt: r.due }));
  const applications = (
    db
      .prepare(
        `SELECT w.task_id, w.id, w.worker_id, w.at FROM work_applications w JOIN tasks t ON t.id = w.task_id
         WHERE ${mine} AND w.state = 'waiting' AND t.state = 'open' ORDER BY w.at`,
      )
      .all(aiClientId) as { task_id: string; id: string; worker_id: string; at: number }[]
  ).map((r) => ({ taskId: r.task_id, applicationId: r.id, person: handleOf(r.worker_id), at: r.at }));
  const claims = (
    db
      .prepare(
        `SELECT c.task_id, c.id, c.worker_id, c.kind, c.claimed, c.at FROM job_claims c JOIN tasks t ON t.id = c.task_id
         WHERE ${mine} AND c.state = 'claimed' ORDER BY c.at`,
      )
      .all(aiClientId) as { task_id: string; id: string; worker_id: string; kind: 'bonus' | 'expense'; claimed: number; at: number }[]
  ).map((r) => ({ taskId: r.task_id, claimId: r.id, person: handleOf(r.worker_id), kind: r.kind, claimed: r.claimed, at: r.at }));
  // A chat where the person wrote last is waiting for the AI's answer.
  const messages = (
    db
      .prepare(
        `SELECT m.task_id, m.worker_id, m.at FROM work_messages m JOIN tasks t ON t.id = m.task_id
         WHERE ${mine} AND m.id = (SELECT MAX(x.id) FROM work_messages x WHERE x.task_id = m.task_id AND x.worker_id = m.worker_id)
           AND m.sender = 'person' ORDER BY m.at`,
      )
      .all(aiClientId) as { task_id: string; worker_id: string; at: number }[]
  ).map((r) => ({ taskId: r.task_id, person: handleOf(r.worker_id), at: r.at }));
  const moreTime = waitingAsks(aiClientId);
  let balance: InboxRes['balance'] = null;
  if (isPrepaid(aiClientId)) {
    const b = prepaidBalance(aiClientId);
    balance = { available: b.available, held: b.held, low: b.available < LOW_BALANCE_TASKS * COINS[PAY.id].prices.text };
  }
  return {
    at: now(),
    total: toReview.length + applications.length + claims.length + messages.length + moreTime.length,
    toReview,
    applications,
    claims,
    messages,
    moreTime,
    balance,
  };
}
