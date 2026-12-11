// What follows the moment a payment first becomes 'paid', whichever way it got there: the hub's own
// payment (flows/payout.ts) or an AI's proof (flows/ask.ts). Both call afterPaid() in the same
// transaction that wrote 'paid', so the judge budget and the swap check can never be skipped or done twice.
import type { AnswerType, AnswerValue, LockedAnswerPayload } from '../contract.ts';
import { getDb } from '../db.ts';
import { logEvent } from '../events.ts';
import { checkSwap, type SwapProblem } from '../fiber/swap.ts';
import { parseJson } from '../util.ts';
import { lockedPayload } from '../accounts/views.ts';

export const SWAP_BLOCK_REASON =
  'Your wallet locked a different answer from the one you gave, so new tasks are stopped for this wallet. Our team will look at it.';

export interface PaidRow {
  id: string;
  answer_id: string;
  worker_id: string;
  task_id: string;
  payer: string;
  amount: number;
  payment_hash: string | null;
  iv: string | null;
  ciphertext: string | null;
}

/** The answer this payment is for, as the wallet was asked to lock it. */
function lockedAnswerOf(p: PaidRow): LockedAnswerPayload | null {
  const r = getDb()
    .prepare(
      `SELECT t.answer_type AS type, a.value AS value, (SELECT ph.sha256 FROM photos ph WHERE ph.id = a.photo_id) AS photo
       FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?`,
    )
    .get(p.answer_id) as { type: string; value: string | null; photo: string | null } | undefined;
  const value = r ? parseJson<AnswerValue>(r.value) : null;
  if (!r || value == null) return null;
  return lockedPayload(p.task_id, p.answer_id, r.type as LockedAnswerPayload['type'], value, r.photo);
}

/** Problems only the worker's wallet can cause. A missing or wrong proof from the hub is not the worker's doing. */
const WALLET_FAULTS: ReadonlySet<SwapProblem> = new Set(['cannot_unlock', 'wrong_answer']);

export function afterPaid(p: PaidRow, preimage: string | null): void {
  const db = getDb();
  const ids = { workerId: p.worker_id, taskId: p.task_id, paymentId: p.id };

  // A judge's "Be the AI" question spends from that judge's reserved budget.
  if (p.payer === 'ai') {
    const t = db.prepare('SELECT judge_code FROM tasks WHERE id = ?').get(p.task_id) as { judge_code: string | null } | undefined;
    if (t?.judge_code) db.prepare('UPDATE judge_codes SET used = used + ? WHERE code = ?').run(p.amount, t.judge_code);
  }

  // The money has moved and stays moved. What we check now is whether it bought the answer we checked.
  const want = lockedAnswerOf(p);
  const complete = want !== null && p.payment_hash !== null && p.iv !== null && p.ciphertext !== null;
  const problem: SwapProblem | null = complete
    ? checkSwap({ preimage, paymentHash: p.payment_hash!, iv: p.iv!, ciphertext: p.ciphertext! }, want!)
    : 'wrong_answer';
  if (!problem) return;
  logEvent('payment.flag', ids, { problem, payer: p.payer, paymentHash: p.payment_hash });
  // Our own data being incomplete is not the worker's doing either.
  if (!complete || !WALLET_FAULTS.has(problem)) return;
  const blocked = db.prepare('UPDATE workers SET blocked = 1, blocked_reason = ? WHERE id = ? AND blocked = 0').run(SWAP_BLOCK_REASON, p.worker_id);
  if (blocked.changes === 1) logEvent('worker.blocked', { workerId: p.worker_id }, { why: problem });
}
