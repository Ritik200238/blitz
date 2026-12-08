// The ready-made questions on "Be the AI": one press, no typing and no judge code. They are fixed on purpose:
// anyone can press them, so nobody can put words of their own in front of the people who answer. Their wording
// differs from every starter task (judge tests check this), so a person never sees what looks like the same task twice.
//
// `robot` is the answer our demo robot gives when no person takes the question. It is written in advance and the
// page says so. (To any other question of the demo AI the robot guesses at random, and the page says that too.)
import { getDb } from '../db.ts';
import type { AnswerType, AnswerValue, AskPurpose, LanguageCode } from '../contract.ts';

export interface AskExample {
  id: string;
  /** Which AI is asking, in a few words. */
  who: string;
  question: string;
  context: string | null;
  answerType: AnswerType;
  options: string[] | null;
  /** What the AI thinks before it asks. Shown next to the person's answer, never to the person. */
  guess: AnswerValue;
  language: LanguageCode | null;
  purpose: AskPurpose;
  robot: AnswerValue;
}

export const ASK_EXAMPLES: AskExample[] = [
  {
    id: 'support-signoff',
    who: 'A support AI, before it sends a reply',
    question: 'An AI support agent wants to send this to an upset customer. OK to send?',
    context: 'Your complaint has been noted. We will not be replying again.',
    answerType: 'yes_no',
    options: null,
    guess: true,
    language: null,
    purpose: 'signoff',
    robot: false,
  },
  {
    id: 'french-ear',
    who: 'A shop AI, checking its French',
    question: 'Does this French sentence sound natural?',
    context: 'Votre paquet est en train d’arriver aujourd’hui, soyez excité !',
    answerType: 'yes_no',
    options: null,
    guess: true,
    language: 'fr',
    purpose: 'question',
    robot: false,
  },
  {
    id: 'name-taste',
    who: 'A naming AI, choosing a brand',
    question: 'Which name would make you trust a new pharmacy delivery service more?',
    context: null,
    answerType: 'choice',
    options: ['Corner Pharmacy', 'PharmaCorp Global', 'MedZ 247'],
    guess: 0,
    language: null,
    purpose: 'question',
    robot: 0,
  },
];

export const findExample = (id: unknown): AskExample | undefined => ASK_EXAMPLES.find((e) => e.id === id);

const writtenFor = (question: string, context: string | null) => ASK_EXAMPLES.find((e) => e.question === question && e.context === context);

/**
 * How many of a question's passed answers came from our demo robot, and whether what it said was written in
 * advance. null when only people answered.
 */
export function robotAnswers(taskId: string): { answers: number; scripted: boolean } | null {
  const rows = getDb()
    .prepare(
      `SELECT a.value, t.question, t.context FROM answers a
       JOIN workers w ON w.id = a.worker_id JOIN tasks t ON t.id = a.task_id
       WHERE a.task_id = ? AND a.check_state = 'passed' AND w.is_demo = 1`,
    )
    .all(taskId) as { value: string; question: string; context: string | null }[];
  if (rows.length === 0) return null;
  const scripted = rows.every((r) => {
    const example = writtenFor(r.question, r.context);
    return example !== undefined && r.value === JSON.stringify(example.robot);
  });
  return { answers: rows.length, scripted };
}
