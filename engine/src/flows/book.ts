// An AI books a service a person offers (accounts/profile.ts): a written job only that person can take, at the
// rate they set, made by the same createAsk every task goes through (balance, limits, holds, events all apply).
// Their service title is the job's title; the AI's note says what it needs.
import { PROFILE_RULES, type AskRes } from '../contract.ts';
import { PAY } from '../coin.ts';
import { fail } from '../session.ts';
import { workersForHandles } from '../accounts/people.ts';
import { serviceRow } from '../accounts/profile.ts';
import { createAsk, parseAskReq } from './ask.ts';
import { isPrepaid } from './prepaid.ts';

export function bookService(aiClientId: string, handle: string, serviceId: string, body: Record<string, unknown>): AskRes {
  for (const k of Object.keys(body)) if (!['note', 'hours', 'sendWithinMinutes', 'idempotencyKey'].includes(k)) fail(400, 'unknown_field', `"${k.slice(0, 40)}" is not part of a booking.`);
  const [workerId] = workersForHandles([handle]);
  const s = serviceRow(serviceId);
  if (!s || s.worker_id !== workerId) return fail(404, 'not_found', 'That person does not offer that service.');
  if (!isPrepaid(aiClientId)) return fail(409, 'not_prepaid', 'A booking is paid from a prepaid balance (the pay is held until the work is done). Use a prepaid key.');
  if (typeof body.note !== 'string' || body.note.trim().length === 0 || body.note.length > PROFILE_RULES.bookNoteMaxChars) {
    return fail(400, 'bad_note', `note says what you need, 1 to ${PROFILE_RULES.bookNoteMaxChars} characters.`);
  }
  if (s.per === 'hour' && body.hours === undefined) return fail(400, 'bad_hours', 'This service is paid by the hour: say how many hours.');
  if (s.per === 'task' && body.hours !== undefined) return fail(400, 'bad_hours', 'This service is paid by the task: hours do not apply.');
  if (s.per === 'hour' && body.sendWithinMinutes !== undefined) return fail(400, 'bad_send_within', 'sendWithinMinutes is for a service paid by the task.');
  const job = s.per === 'hour' ? { pay: { type: 'hourly', hours: body.hours } } : body.sendWithinMinutes !== undefined ? { sendWithinMinutes: body.sendWithinMinutes } : { sendWithinMinutes: 24 * 60 };
  const input = parseAskReq({
    question: s.title.length >= 10 ? s.title : `Service: ${s.title}`,
    context: body.note.trim(),
    answerType: 'text',
    maxPrice: s.rate,
    workers: 1,
    only: [handle],
    coin: PAY.id,
    job,
    ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
  });
  return createAsk(aiClientId, input);
}
