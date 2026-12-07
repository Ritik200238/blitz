// The test task (PRD feature 6): 3 questions with known answers before any money moves.
// A question is handed to a worker by creating its `answers` row ('started'). Because a worker can
// have only one answers row per task, a second attempt can never get a question from the first.
// Passing sets workers.test_state = 'passed'; the money part reacts to that row. We do not call it.
import { TEST_QUESTIONS, type AnswerValue, type TestGetRes, type TestPostRes } from '../contract.ts';
import { attemptsLeft, gradeTest, testStateAfter } from '../checks/test-task.ts';
import { validateAnswer } from '../checks/validate.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail, isPaused, type WorkerRow } from '../session.ts';
import { newId, parseJson } from '../util.ts';
import { isRecord } from './http.ts';
import { taskView, workerView, type TaskRow } from './views.ts';

interface OpenQuestion extends TaskRow {
  answer_id: string;
  started_at: number;
}

function guard(w: WorkerRow): void {
  if (isPaused()) fail(503, 'paused', 'We are taking a short break. Please come back soon.');
  if (w.blocked === 1) fail(403, 'blocked', w.blocked_reason ?? 'New tasks are stopped for this wallet.');
  if (w.test_state === 'passed') fail(409, 'test_passed', 'You already passed the test.');
  if (attemptsLeft(w.test_attempts) === 0) fail(403, 'no_attempts_left', 'There are no test tries left for this wallet.');
}

/** The questions this worker has been given and has not sent answers for yet. */
function openQuestions(workerId: string): OpenQuestion[] {
  return getDb()
    .prepare(
      `SELECT t.*, a.id AS answer_id, a.started_at
       FROM answers a JOIN tasks t ON t.id = a.task_id
       WHERE a.worker_id = ? AND t.kind = 'test' AND a.check_state = 'started'
       ORDER BY a.rowid`,
    )
    .all(workerId) as OpenQuestion[];
}

export function getTest(w: WorkerRow): TestGetRes {
  guard(w);
  const db = getDb();
  const questions = db.transaction((): OpenQuestion[] => {
    const open = openQuestions(w.id);
    // Asking again before answering returns the same questions: reloading the page must not be a way to shop for easier ones.
    if (open.length >= TEST_QUESTIONS) return open;
    const fresh = db
      .prepare(
        `SELECT t.* FROM tasks t JOIN known_answers k ON k.task_id = t.id AND k.use = 'test'
         WHERE t.kind = 'test' AND t.state = 'open'
           AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = t.id AND a.worker_id = ?)
         ORDER BY RANDOM() LIMIT ?`,
      )
      .all(w.id, TEST_QUESTIONS - open.length) as TaskRow[];
    if (open.length + fresh.length < TEST_QUESTIONS) return [];
    const at = now();
    const insert = db.prepare("INSERT INTO answers (id, task_id, worker_id, check_state, started_at) VALUES (?, ?, ?, 'started', ?)");
    for (const t of fresh) insert.run(newId('a'), t.id, w.id, at);
    return openQuestions(w.id);
  })();
  if (questions.length < TEST_QUESTIONS) fail(503, 'no_test_questions', 'The test is not ready yet. Please try again soon.');
  return { attempt: w.test_attempts + 1, questions: questions.map(taskView) };
}

export function submitTest(w: WorkerRow, body: Record<string, unknown>): TestPostRes {
  guard(w);
  const db = getDb();
  const open = openQuestions(w.id);
  if (open.length !== TEST_QUESTIONS) fail(409, 'no_test_open', 'Please open the test first.');

  // The answers must be for exactly the questions that were handed out: no extras, none missing, none twice.
  const list = Array.isArray(body.answers) ? body.answers : null;
  if (!list || list.length !== open.length) fail(400, 'bad_test_answers', 'Please answer every question.');
  const byId = new Map(open.map((q) => [q.id, q]));
  const given = new Map<string, AnswerValue>();
  for (const item of list!) {
    const q = isRecord(item) && typeof item.taskId === 'string' ? byId.get(item.taskId) : undefined;
    if (!q || given.has(q.id)) return fail(400, 'bad_test_answers', 'Please answer every question.');
    const v = validateAnswer(q.answer_type, (item as Record<string, unknown>).value, parseJson<string[]>(q.options));
    if (!v.ok) return fail(400, 'bad_answer', v.reason);
    given.set(q.id, v.value);
  }

  const known = new Map<string, AnswerValue>();
  const knownStmt = db.prepare("SELECT answer FROM known_answers WHERE task_id = ? AND use = 'test'");
  for (const q of open) {
    const k = knownStmt.get(q.id) as { answer: string } | undefined;
    if (k) known.set(q.id, JSON.parse(k.answer) as AnswerValue);
  }
  const grade = gradeTest(given, known);

  const attemptsUsed = w.test_attempts + 1;
  const state = testStateAfter(attemptsUsed, grade.passed);
  db.transaction(() => {
    const at = now();
    const update = db.prepare(
      'UPDATE answers SET value = ?, check_state = ?, check_reason = ?, submitted_at = ?, duration_ms = ? WHERE id = ?',
    );
    for (const q of open) {
      const ok = grade.byTask.get(q.id) === true;
      update.run(JSON.stringify(given.get(q.id)), ok ? 'passed' : 'failed', ok ? null : 'wrong_known_answer', at, Math.max(0, at - q.started_at), q.answer_id);
    }
    db.prepare('UPDATE workers SET test_attempts = ?, test_state = ? WHERE id = ?').run(attemptsUsed, state, w.id);
    const type = state === 'passed' ? 'test.passed' : state === 'failed' ? 'test.failed' : 'test.retry';
    logEvent(type, { workerId: w.id }, { attempt: attemptsUsed, correct: grade.correct, total: grade.total });
  })();

  const row = db.prepare('SELECT * FROM workers WHERE id = ?').get(w.id) as WorkerRow;
  return { passed: grade.passed, correct: grade.correct, total: grade.total, attemptsLeft: attemptsLeft(attemptsUsed), worker: workerView(row) };
}
