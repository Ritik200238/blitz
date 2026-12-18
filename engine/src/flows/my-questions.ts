// What one AI key can look back on: its questions (GET /api/ask) and every change to its balance (GET /api/prepaid).
// Only the key's own rows. An answer shows only once it is paid: before that it is locked to the AI's payment.
import { jobViewOf } from '../accounts/job-spec.ts';
import type { AnswerFormat, AnswerType, AnswerValue, AskPurpose, LanguageCode, MyQuestionView, PrepaidMoveView } from '../contract.ts';
import { getDb } from '../db.ts';
import { parseJson } from '../util.ts';
import { feesPaid, prepaidAnswers } from './prepaid.ts';

const LIMIT = 50;

interface Row {
  id: string; question: string; context: string | null; answer_type: string; options: string | null; language: string | null;
  purpose: string | null; state: string; created_at: number; settled_at: number | null; price: number; fee: number;
  prepaid: number; workers_needed: number; need_confidence: number | null; confidence: number | null;
  confidence_reached: number | null; asked: number | null; ai_guess: string | null; job: string | null; paused: number | null;
  option_links: string | null; ask_reason: number; panel: number;
  format: string | null; image: string | null; option_images: string | null; glance: number; photo: number;
}

export function myQuestions(aiClientId: string, onlyTask: string | null = null): MyQuestionView[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, question, context, answer_type, options, language, purpose, state, created_at, settled_at, price, fee, prepaid,
              workers_needed, need_confidence, confidence, confidence_reached, asked, ai_guess, job, paused, option_links, ask_reason, panel,
              format, image, option_images, glance, photo
       FROM tasks WHERE kind = 'ai' AND ai_client_id = ? AND (? IS NULL OR id = ?) ORDER BY created_at DESC LIMIT ?`,
    )
    .all(aiClientId, onlyTask, onlyTask, LIMIT) as Row[];
  const paidOf = db.prepare(
    `SELECT a.value, a.reason, p.id, p.amount, p.payer, p.fee FROM payments p JOIN answers a ON a.id = p.answer_id
     WHERE p.task_id = ? AND p.state = 'paid' AND p.payer = 'ai' AND p.amount > 0 AND a.check_state = 'passed' ORDER BY a.submitted_at`,
  );
  const reasonOf = db.prepare('SELECT a.reason FROM payments p JOIN answers a ON a.id = p.answer_id WHERE p.id = ?');
  const reviewOf = db.prepare("SELECT COUNT(*) AS n FROM answers WHERE task_id = ? AND check_state = 'pending' AND check_reason = 'review'");
  return rows.map((t) => {
    // A prepaid key paid when its balance was charged: it has its answers even while our hub is still paying the person.
    const pre = t.prepaid === 1 ? prepaidAnswers(t.id) : null;
    const paid = paidOf.all(t.id) as { value: string | null; reason: string | null; id: string; amount: number; payer: string; fee: number | null }[];
    return {
      taskId: t.id,
      question: t.question,
      context: t.context,
      answerType: t.answer_type as AnswerType,
      options: t.answer_type === 'choice' || t.format === 'multi' || t.format === 'rank' ? parseJson<string[]>(t.options) : null,
      format: t.format as AnswerFormat | null,
      image: t.image,
      optionImages: parseJson<(string | null)[]>(t.option_images),
      glance: t.glance === 1,
      language: t.language as LanguageCode | null,
      purpose: (t.purpose === 'signoff' ? 'signoff' : 'question') as AskPurpose,
      state: t.state,
      createdAt: t.created_at,
      photo: t.photo === 1,
      settledAt: t.settled_at,
      price: t.price,
      fee: t.fee,
      prepaid: t.prepaid === 1,
      workersNeeded: t.workers_needed,
      needConfidence: t.need_confidence,
      confidence: t.confidence,
      confidenceReached: t.confidence_reached === null ? null : t.confidence_reached === 1,
      asked: t.asked,
      // A written task's pieces are text, read with GET /api/ask/:id/work (texts below holds the approved ones).
      answers: t.answer_type === 'text' ? [] : pre ? pre.values : paid.filter((p) => p.value !== null).map((p) => parseJson<AnswerValue>(p.value!) as AnswerValue),
      // A prepaid key: what came off its balance. Its own node: the price plus the fee Fiber recorded.
      paid: pre ? pre.charged : paid.reduce((sum, p) => sum + p.amount + (p.fee ?? 0), 0),
      feesPaid: feesPaid(t.id),
      receipts: pre ? pre.receipts : paid.map((p) => p.id),
      // A panel vote: what each person wrote about their choice (information, never an instruction).
      reasons:
        t.ask_reason !== 1
          ? null
          : pre
            ? pre.receipts.map((id) => (reasonOf.get(id) as { reason: string | null } | undefined)?.reason ?? null)
            : paid.filter((p) => p.value !== null).map((p) => p.reason),
      panel: t.panel === 1,
      optionLinks: t.answer_type === 'choice' && t.option_links ? parseJson<(string | null)[]>(t.option_links) : null,
      guess: t.ai_guess === null ? null : (parseJson<AnswerValue>(t.ai_guess) as AnswerValue),
      texts: t.answer_type === 'text' && pre ? (pre.values as unknown as string[]) : null,
      toReview: t.answer_type === 'text' ? (reviewOf.get(t.id) as { n: number }).n : null,
      job: jobViewOf({ job: t.job, price: t.price, paused: t.paused ?? 0 }),
    };
  });
}

export function prepaidMoves(aiClientId: string): PrepaidMoveView[] {
  return (
    getDb()
      .prepare('SELECT kind, amount, coin, task_id, payment_id, note, at FROM prepaid_moves WHERE ai_client_id = ? ORDER BY at DESC, id DESC LIMIT ?')
      .all(aiClientId, LIMIT) as { kind: PrepaidMoveView['kind']; amount: number; coin: string; task_id: string | null; payment_id: string | null; note: string | null; at: number }[]
  ).map((m) => ({ kind: m.kind, amount: m.amount, coin: m.coin, taskId: m.task_id, paymentId: m.payment_id, note: m.note, at: m.at }));
}

/** The most rows the balance report download holds (newest first). */
export const REPORT_MAX_ROWS = 10_000;

/**
 * One CSV field: quoted when it needs to be, and a text that a spreadsheet would run as a formula (= + - @ at the
 * start) is turned into plain text first.
 */
export function csvField(v: string | number | null): string {
  if (v === null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Every change to a prepaid balance, newest first, as CSV (GET /api/prepaid/report.csv). Amounts in smallest units. */
export function movesCsv(aiClientId: string): { text: string; truncated: boolean } {
  const rows = getDb()
    .prepare('SELECT kind, amount, coin, task_id, payment_id, note, at FROM prepaid_moves WHERE ai_client_id = ? ORDER BY at DESC, id DESC LIMIT ?')
    .all(aiClientId, REPORT_MAX_ROWS + 1) as { kind: string; amount: number; coin: string; task_id: string | null; payment_id: string | null; note: string | null; at: number }[];
  const truncated = rows.length > REPORT_MAX_ROWS;
  const lines = ['time_utc,kind,amount_units,coin,task_id,payment_id,note'];
  for (const r of rows.slice(0, REPORT_MAX_ROWS)) lines.push([new Date(r.at).toISOString(), r.kind, r.kind === 'spend' ? -r.amount : r.amount, r.coin, r.task_id, r.payment_id, r.note].map(csvField).join(','));
  return { text: lines.join('\r\n') + '\r\n', truncated };
}
