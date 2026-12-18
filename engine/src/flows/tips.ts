// A tip: an AI pays a person extra for an answer it liked (RentAHuman's tips and bonuses), over Fiber like any pay.
//
// A tip is stored as its own small paid item: a task of kind 'tip' (already settled, never listed), one passed
// answer and one payment. So the payout, the person's earnings, receipts and our books all handle it with no
// special case. Prepaid keys only for now: the tip comes off the balance and our hub pays the person. An AI that
// pays from its own node gets a clear 409 (NOT built yet: it would need a second invoice round for one answer).
import { noteBalance, rearmBalance } from './low-balance.ts';
import { requireAllowed } from './screen.ts';
import { requireWithinLimits } from './limits.ts';
import { TIP_NOTE_MAX_CHARS, type TipRes } from '../contract.ts';
import { shortText } from './jobs.ts';
import { PAY, payLineMost } from '../coin.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId } from '../util.ts';
import { createPayment } from '../accounts/pay.ts';
import { feeFor } from './fee.ts';
import { isPrepaid, prepaidBalance } from './prepaid.ts';

/** A tip is at most this many times what the answer paid, so a typo cannot empty a balance. (our choice) */
export const TIP_MAX_TIMES_PRICE = 10;

export function tipAnswer(aiClientId: string, taskId: string, body: Record<string, unknown>): TipRes {
  const { receiptId, amount } = body;
  for (const k of Object.keys(body)) if (!['receiptId', 'amount', 'note'].includes(k)) fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a tip.`);
  const note = shortText(body.note, TIP_NOTE_MAX_CHARS, 'note', 'bad_note', true) ?? null;
  requireAllowed([note]);
  if (typeof receiptId !== 'string') return fail(400, 'bad_receipt', 'Send receiptId: one of the receipts of this question.');
  const db = getDb();
  const paid = db
    .prepare(
      `SELECT p.worker_id, p.amount, t.coin FROM payments p JOIN tasks t ON t.id = p.task_id
       WHERE p.id = ? AND p.task_id = ? AND t.kind = 'ai' AND t.ai_client_id = ? AND p.amount > 0`,
    )
    .get(receiptId, taskId, aiClientId) as { worker_id: string; amount: number; coin: string } | undefined;
  if (!paid) return fail(404, 'not_found', 'No paid answer with that receipt on this question.');
  if (!isPrepaid(aiClientId)) return fail(409, 'not_prepaid', 'Tips come from a prepaid balance for now. A key that pays from its own node cannot tip yet.');
  // Never more than one pay line can carry either: a bigger tip could never reach the person.
  const line = payLineMost();
  const most = Math.min(paid.amount * TIP_MAX_TIMES_PRICE, line);
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > most) {
    const why = most === line ? 'the most one pay line can carry' : `${TIP_MAX_TIMES_PRICE} times what the answer paid`;
    return fail(400, 'bad_amount', `amount must be a whole number of units from 1 to ${most} (${why}).`);
  }
  if (paid.coin !== PAY.id) return fail(409, 'wrong_coin', 'That answer was paid in a coin we no longer pay in.');
  const fee = feeFor(amount);
  const id = newId('t');
  const answerId = newId('a');
  const at = now();
  rearmBalance(aiClientId);
  const paymentId = db.transaction(() => {
    requireWithinLimits(aiClientId, null, amount + fee);
    if (prepaidBalance(aiClientId).available < amount + fee) {
      fail(402, 'balance_low', 'Your prepaid balance has too little free for this tip. Top up with POST /api/prepaid/topup.');
    }
    // 'answered' while the payment is made, so the balance is charged exactly as for an answer; then settled.
    db.prepare(
      `INSERT INTO tasks (id, kind, question, context, answer_type, price, workers_needed, ai_client_id, state, created_at, coin, prepaid, fee, notified_state)
       VALUES (?, 'tip', 'A tip from the AI', ?, 'yes_no', ?, 1, ?, 'answered', ?, ?, 1, ?, 'settled')`,
    ).run(id, note, amount, aiClientId, at, PAY.id, fee);
    // A tip on a private question is as private as the question.
    db.prepare('UPDATE tasks SET private = COALESCE((SELECT private FROM tasks WHERE id = ?), 1) WHERE id = ?').run(taskId, id);
    db.prepare(
      "INSERT INTO answers (id, task_id, worker_id, value, check_state, check_reason, started_at, submitted_at, duration_ms) VALUES (?, ?, ?, 'true', 'passed', 'tip', ?, ?, 0)",
    ).run(answerId, id, paid.worker_id, at, at);
    const p = createPayment({ answerId, workerId: paid.worker_id, taskId: id, taskKind: 'ai', price: amount });
    db.prepare("UPDATE tasks SET state = 'settled', settled_at = ?, result = 'true' WHERE id = ?").run(at, id);
    return p.paymentId;
  })();
  noteBalance(aiClientId);
  logEvent('tip.created', { workerId: paid.worker_id, taskId: id, paymentId }, { forTask: taskId, amount, fee });
  return { tipId: paymentId, amount, fee };
}
