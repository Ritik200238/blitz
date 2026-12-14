// What happens the moment an answer passes its check: a `payments` row appears.
// We only write the row. The money part sees it and does the paying (docs/ARCHITECTURE.md).
// Always called inside the caller's transaction, so "answer passed" and "payment exists" can never disagree.
import type { PaymentState } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { newId } from '../util.ts';
import { chargeForPayment } from '../flows/prepaid.ts';

export interface PassedAnswer {
  answerId: string;
  workerId: string;
  taskId: string;
  taskKind: string;
  price: number;
  /** Set to pay from our server whatever the task kind (a screen-out fee on an AI's question). */
  payer?: 'server';
  /** A job's extra (a check-in's pay, a bonus, an expense): charged to the job it belongs to, which holds it,
   *  whatever state the job is in by now (flows/jobs.ts payItem). */
  chargeTaskId?: string;
}

export interface CreatedPayment {
  paymentId: string;
  state: Extract<PaymentState, 'awaiting_invoice' | 'awaiting_channel'>;
}

/** Who pays: the AI for its own questions; our server for our own tasks and for hidden checks. */
export const payerFor = (taskKind: string): 'server' | 'ai' => (taskKind === 'ai' ? 'ai' : 'server');

/** Pay line ready -> ask the wallet for an invoice now. Otherwise the pay waits in line until it is. */
export const firstPaymentState = (payLineState: string): CreatedPayment['state'] =>
  payLineState === 'ready' ? 'awaiting_invoice' : 'awaiting_channel';

export function createPayment(a: PassedAnswer): CreatedPayment {
  const db = getDb();
  // Read the pay line now, not from an older copy of the worker: it may have become ready a moment ago.
  const w = db.prepare('SELECT channel_state FROM workers WHERE id = ?').get(a.workerId) as { channel_state: string };
  const paymentId = newId('p');
  // A prepaid key's question: our hub pays the worker and the price comes off the key's balance.
  const task = db.prepare('SELECT ai_client_id, prepaid, coin, state, fee FROM tasks WHERE id = ?').get(a.taskId) as
    | { ai_client_id: string | null; prepaid: number; coin: string; state: string; fee: number }
    | undefined;
  const prepaid = a.payer === undefined && a.taskKind === 'ai' && task?.prepaid === 1 && task.ai_client_id !== null;
  const payer = a.payer ?? (prepaid ? 'server' : payerFor(a.taskKind));
  const state = firstPaymentState(w.channel_state);
  // The coin is the task's: a task priced in one coin is paid in that coin.
  db.prepare('INSERT INTO payments (id, answer_id, worker_id, task_id, payer, amount, state, created_at, coin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT coin FROM tasks WHERE id = ?))').run(
    paymentId,
    a.answerId,
    a.workerId,
    a.taskId,
    payer,
    a.price,
    state,
    now(),
    a.taskId,
  );
  // Only a question still running is charged: once it closed, its hold was let go, and the AI has its result.
  // An answer that passes after that is still paid to the worker, by our server, at our cost.
  const charge = prepaid && (a.chargeTaskId !== undefined || task.state === 'open' || task.state === 'answered');
  if (prepaid && !charge) logEvent('prepaid.late_answer', { workerId: a.workerId, taskId: a.taskId, paymentId }, { amount: a.price, taskState: task.state });
  // The price, plus our fee on it: a prepaid key has no payment of its own for Fiber to take the fee from (flows/fee.ts).
  if (charge) chargeForPayment({ aiClientId: task!.ai_client_id!, taskId: a.chargeTaskId ?? a.taskId, paymentId, amount: a.price + (task!.fee ?? 0), coin: task!.coin });
  logEvent('payment.created', { workerId: a.workerId, taskId: a.taskId, paymentId }, { amount: a.price, payer, state, ...(prepaid ? { prepaid: true } : {}) });
  return { paymentId, state };
}
