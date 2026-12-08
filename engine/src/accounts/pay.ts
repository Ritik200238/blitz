// What happens the moment an answer passes its check: a `payments` row appears.
// We only write the row. The money part sees it and does the paying (docs/ARCHITECTURE.md).
// Always called inside the caller's transaction, so "answer passed" and "payment exists" can never disagree.
import type { PaymentState } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { newId } from '../util.ts';

export interface PassedAnswer {
  answerId: string;
  workerId: string;
  taskId: string;
  taskKind: string;
  price: number;
  /** Set to pay from our server whatever the task kind (a screen-out fee on an AI's question). */
  payer?: 'server';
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
  const payer = a.payer ?? payerFor(a.taskKind);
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
  logEvent('payment.created', { workerId: a.workerId, taskId: a.taskId, paymentId }, { amount: a.price, payer, state });
  return { paymentId, state };
}
