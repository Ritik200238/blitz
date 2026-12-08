// Puts the starter questions into the database. Safe to run again and again:
// each item's task id is made from its `key`, so a second run finds the same rows.
// A re-run refreshes the wording, options, price and known answer of an item, and never touches
// what happened to it since (state, result, answers, payments).
import { createHash } from 'node:crypto';
import { PAY } from '../coin.ts';
import { validateAnswer } from '../checks/validate.ts';
import { getDb, now } from '../db.ts';
import { TRUST_LEVELS } from '../contract.ts';
import { HIDDEN_SEED, PLATFORM_SEED, TEST_SEED, type SeedItem, RETIRED_PLATFORM_KEYS, RETIRED_HIDDEN_KEYS, languageOf } from './data.ts';

type SeedKind = 'test' | 'golden' | 'platform';

/**
 * Looks exactly like a normal task id ('t_' + 12 characters) and says nothing about the kind:
 * the id is sent to the browser, and a hidden check must not be recognisable by it.
 */
export function seedTaskId(key: string): string {
  return `t_${createHash('sha256').update(`blitz-seed:${key}`).digest().subarray(0, 9).toString('base64url')}`;
}

/** Throws on a broken item, so a typo in data.ts can never reach the database. */
export function checkSeedItem(kind: SeedKind, item: SeedItem): void {
  const where = `seed item ${item.key}`;
  if (!item.question.trim()) throw new Error(`${where}: empty question`);
  if (item.type === 'choice') {
    if (!item.options || item.options.length < 2) throw new Error(`${where}: a choice needs at least 2 options`);
    if (new Set(item.options).size !== item.options.length) throw new Error(`${where}: the same option twice`);
  } else if (item.options) throw new Error(`${where}: only a choice has options`);

  if (item.level !== undefined && kind !== 'platform') throw new Error(`${where}: only platform tasks have a level`);
  if (kind === 'platform') {
    if (item.answer !== undefined) throw new Error(`${where}: platform tasks have no known answer`);
  } else {
    const v = validateAnswer(item.type, item.answer, item.options ?? null);
    if (!v.ok) throw new Error(`${where}: known answer is not valid (${v.reason})`);
  }
}

export interface SeedSummary {
  test: number;
  hidden: number;
  platform: number;
  /** Rows that were not in the database before this run. */
  added: number;
}

/** A better-paid task pays its level's multiple of the normal price. */
const payTimes = (item: SeedItem) => TRUST_LEVELS.find((l) => l.level === (item.level ?? 1))!.payTimes;

export function seedAll(): SeedSummary {
  const db = getDb();
  const sets: [SeedKind, SeedItem[]][] = [
    ['test', TEST_SEED],
    ['golden', HIDDEN_SEED],
    ['platform', PLATFORM_SEED],
  ];
  const keys = new Set<string>();
  for (const [kind, items] of sets) {
    for (const item of items) {
      if (keys.has(item.key)) throw new Error(`seed item ${item.key}: key used twice`);
      keys.add(item.key);
      checkSeedItem(kind, item);
    }
  }

  const exists = db.prepare('SELECT 1 FROM tasks WHERE id = ?');
  const upsertTask = db.prepare(
    `INSERT INTO tasks (id, kind, question, context, answer_type, options, price, workers_needed, state, created_at, coin, language, standing, min_level)
     VALUES (@id, @kind, @question, @context, @answer_type, @options, @price, @workers_needed, 'open', @created_at, '${PAY.id}', @language, @standing, @min_level)
     ON CONFLICT(id) DO UPDATE SET question = excluded.question, context = excluded.context, answer_type = excluded.answer_type,
       options = excluded.options, price = excluded.price, workers_needed = excluded.workers_needed, coin = excluded.coin,
       language = excluded.language, standing = excluded.standing, min_level = excluded.min_level,
       state = CASE WHEN excluded.standing = 1 AND tasks.state IN ('answered', 'no_agreement') THEN 'open' ELSE tasks.state END`,
  );
  const upsertKnown = db.prepare(
    `INSERT INTO known_answers (task_id, answer, use) VALUES (?, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET answer = excluded.answer, use = excluded.use`,
  );

  let added = 0;
  db.transaction(() => {
    const at = now();
    for (const [kind, items] of sets) {
      for (const item of items) {
        const id = seedTaskId(item.key);
        if (!exists.get(id)) added += 1;
        upsertTask.run({
          id,
          kind,
          question: item.question,
          context: item.context ?? null,
          answer_type: item.type,
          options: item.options ? JSON.stringify(item.options) : null,
          // The test is not paid work: passing it is what unlocks paid work.
          price: kind === 'test' ? 0 : PAY.prices[item.type] * payTimes(item),
          min_level: item.level ?? 1,
          // One person each, paid at once: nobody's pay waits for strangers on our own questions.
          workers_needed: 1,
          standing: kind === 'platform' ? 1 : 0,
          created_at: at,
          // The test is for everyone, so it never needs a language.
          language: kind === 'test' ? null : (languageOf(item) ?? null),
        });
        if (kind !== 'platform') upsertKnown.run(id, JSON.stringify(item.answer), kind === 'test' ? 'test' : 'hidden');
      }
    }
    // Retired items: cancel them while nobody has sent an answer (only opening one does not count). Answered ones keep their history.
    const retire = db.prepare(
      "UPDATE tasks SET state = 'cancelled' WHERE id = ? AND state = 'open' AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.task_id = tasks.id AND a.check_state != 'started')",
    );
    for (const key of RETIRED_PLATFORM_KEYS) retire.run(seedTaskId(key));
    // A hidden check belongs to nobody's work: it simply stops being shown. Past answers keep their history.
    const retireCheck = db.prepare("UPDATE tasks SET state = 'cancelled' WHERE id = ? AND kind = 'golden' AND state = 'open'");
    for (const key of RETIRED_HIDDEN_KEYS) retireCheck.run(seedTaskId(key));
  })();
  return { test: TEST_SEED.length, hidden: HIDDEN_SEED.length, platform: PLATFORM_SEED.length, added };
}
