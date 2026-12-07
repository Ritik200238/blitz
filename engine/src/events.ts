// Append-only feed (Inside view, debugging). Never log keys, tokens or payment secrets that are not yet settled.
import { getDb, now } from './db.ts';

export function logEvent(type: string, ids: { workerId?: string; taskId?: string; paymentId?: string } = {}, data: unknown = null) {
  getDb()
    .prepare('INSERT INTO events (at, type, worker_id, task_id, payment_id, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(now(), type, ids.workerId ?? null, ids.taskId ?? null, ids.paymentId ?? null, data == null ? null : JSON.stringify(data));
}
