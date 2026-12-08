// Admin: list, add and cancel tasks. This is the only place outside the checks that reads `known_answers`,
// and its results only ever go out through /api/admin.
import { PAY } from '../coin.ts';
import type { AnswerType, AnswerValue } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { newId, parseJson } from '../util.ts';
import type { AdminTask, AdminTasksRes } from './judge-api.ts';
import { checkTaskInput } from './task-input.ts';

interface TaskListRow {
  id: string; kind: string; question: string; context: string | null; answer_type: string; options: string | null;
  price: number; workers_needed: number; state: string; created_at: number;
  known_answer: string | null; answers: number; payments: number; paid: number;
  ai_is_demo: number | null; judge_label: string | null;
}

const TASK_SELECT = `
  SELECT t.id, t.kind, t.question, t.context, t.answer_type, t.options, t.price, t.workers_needed, t.state, t.created_at,
         k.answer AS known_answer,
         (SELECT COUNT(*) FROM answers a WHERE a.task_id = t.id AND a.value IS NOT NULL) AS answers,
         (SELECT COUNT(*) FROM payments p WHERE p.task_id = t.id) AS payments,
         (SELECT COUNT(*) FROM payments p WHERE p.task_id = t.id AND p.state = 'paid') AS paid,
         ac.is_demo AS ai_is_demo,
         jc.label AS judge_label
  FROM tasks t
  LEFT JOIN known_answers k ON k.task_id = t.id
  LEFT JOIN ai_clients ac ON ac.id = t.ai_client_id
  LEFT JOIN judge_codes jc ON jc.code = t.judge_code
`;

function toAdminTask(r: TaskListRow): AdminTask {
  const answerType = r.answer_type as AnswerType;
  return {
    id: r.id,
    kind: r.kind as AdminTask['kind'],
    question: r.question,
    context: r.context,
    answerType,
    options: answerType === 'choice' ? parseJson<string[]>(r.options) : null,
    price: r.price,
    workersNeeded: r.workers_needed,
    state: r.state,
    createdAt: r.created_at,
    knownAnswer: parseJson<AnswerValue>(r.known_answer),
    answers: r.answers,
    payments: r.payments,
    paid: r.paid,
    askedByDemoAi: r.ai_is_demo === 1,
    judgeCodeLabel: r.judge_label,
  };
}

function getTask(id: string): AdminTask | null {
  const row = getDb().prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id) as TaskListRow | undefined;
  return row ? toAdminTask(row) : null;
}

const KIND_FILTERS = ['platform', 'ai', 'golden', 'test'];

export function listTasks(kind: string | undefined, state: string | undefined, limit: number): AdminTasksRes {
  const where: string[] = [];
  const params: unknown[] = [];
  if (kind && KIND_FILTERS.includes(kind)) { where.push('t.kind = ?'); params.push(kind); }
  if (state && /^[a-z_]{1,20}$/.test(state)) { where.push('t.state = ?'); params.push(state); }
  const rows = getDb()
    .prepare(`${TASK_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.created_at DESC, t.rowid DESC LIMIT ?`)
    .all(...params, limit) as TaskListRow[];
  const open = { platform: 0, ai: 0, golden: 0, test: 0 };
  const counts = getDb().prepare("SELECT kind, COUNT(*) AS n FROM tasks WHERE state = 'open' GROUP BY kind").all() as { kind: string; n: number }[];
  for (const c of counts) if (c.kind in open) open[c.kind as keyof typeof open] = c.n;
  return { tasks: rows.map(toAdminTask), open };
}

export function addTask(input: unknown): AdminTask {
  const checked = checkTaskInput(input);
  if (!checked.ok) return fail(422, `bad_${checked.field}`, checked.message);
  const t = checked.task;
  const db = getDb();

  // A double click must not add the same question twice.
  const twin = db
    .prepare("SELECT id FROM tasks WHERE state = 'open' AND kind = ? AND answer_type = ? AND question = ?")
    .get(t.kind, t.answerType, t.question) as { id: string } | undefined;
  if (twin) return fail(409, 'duplicate_task', 'The same open question already exists.');

  const id = newId('t');
  // One transaction: a hidden check must never exist without its right answer (it would look like a normal task).
  db.transaction(() => {
    db.prepare(
      `INSERT INTO tasks (id, kind, question, context, answer_type, options, price, workers_needed, state, created_at, coin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, '${PAY.id}')`,
    ).run(id, t.kind, t.question, t.context, t.answerType, t.options ? JSON.stringify(t.options) : null, t.price, t.workersNeeded, now());
    if (t.kind !== 'platform') {
      db.prepare('INSERT INTO known_answers (task_id, answer, use) VALUES (?, ?, ?)').run(id, JSON.stringify(t.knownAnswer), t.kind === 'test' ? 'test' : 'hidden');
    }
    // The event carries no task id, kind or answer: the feed is shown to judges, who are also workers.
    logEvent('admin.task_added');
  })();
  return getTask(id)!;
}

export function cancelTask(id: string): AdminTask {
  const db = getDb();
  const changed = db.prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ? AND state = 'open'").run(id).changes;
  const task = getTask(id);
  if (!task) return fail(404, 'no_task', 'No such task.');
  if (changed === 0) return fail(409, 'not_open', `Only an open task can be cancelled. This one is ${task.state}.`);
  logEvent('admin.task_cancelled');
  return task;
}
