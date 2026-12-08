// The starter questions: enough of them, well-formed, right answers really right, and seeding is repeatable.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { COINS, LANGUAGE_CODES, type TasksRes, type TestGetRes, type TestPostRes, TRUST_LEVELS } from '../../src/contract.ts';
import { getDb, resetDbForTests } from '../../src/db.ts';
import { HIDDEN_SEED, PLATFORM_SEED, RETIRED_HIDDEN_KEYS, RETIRED_PLATFORM_KEYS, TEST_SEED, languageOf, type SeedItem } from '../../src/seed/data.ts';
import { checkSeedItem, seedAll, seedTaskId } from '../../src/seed/seed.ts';
import { auth, json, readyWorker, registerWorker, row, rows } from './helpers.ts';

beforeEach(() => {
  resetDbForTests();
});

const ALL: [string, SeedItem[]][] = [
  ['test', TEST_SEED],
  ['hidden', HIDDEN_SEED],
  ['platform', PLATFORM_SEED],
];

describe('seed data', () => {
  it('has at least 9 test questions, 20 hidden checks and 30 platform tasks', () => {
    expect(TEST_SEED.length).toBeGreaterThanOrEqual(9);
    expect(HIDDEN_SEED.length).toBeGreaterThanOrEqual(20);
    expect(PLATFORM_SEED.length).toBeGreaterThanOrEqual(30);
  });

  it('every item is well-formed and every key is used once', () => {
    const keys = new Set<string>();
    for (const item of TEST_SEED) checkSeedItem('test', item);
    for (const item of HIDDEN_SEED) checkSeedItem('golden', item);
    for (const item of PLATFORM_SEED) checkSeedItem('platform', item);
    for (const [, items] of ALL) {
      for (const item of items) {
        expect(keys.has(item.key), item.key).toBe(false);
        keys.add(item.key);
        expect(item.question.length, item.key).toBeGreaterThan(10);
        expect(item.question.length, item.key).toBeLessThan(200);
      }
    }
  });

  it('checkSeedItem catches broken items', () => {
    expect(() => checkSeedItem('test', { key: 'x', type: 'choice', question: 'Pick one of these?', options: ['A', 'B'], answer: 2 })).toThrow();
    expect(() => checkSeedItem('test', { key: 'x', type: 'yes_no', question: 'Is this a question?' })).toThrow();
    expect(() => checkSeedItem('golden', { key: 'x', type: 'number', question: 'How many are there?', answer: true })).toThrow();
    expect(() => checkSeedItem('golden', { key: 'x', type: 'choice', question: 'Pick one of these?', options: ['A'], answer: 0 })).toThrow();
    expect(() => checkSeedItem('golden', { key: 'x', type: 'choice', question: 'Pick one of these?', options: ['A', 'A'], answer: 0 })).toThrow();
    expect(() => checkSeedItem('platform', { key: 'x', type: 'yes_no', question: 'Is this a question?', answer: true })).toThrow();
    expect(() => checkSeedItem('platform', { key: 'x', type: 'yes_no', question: 'Is this a question?', options: ['A', 'B'] })).toThrow();
  });

  it('every test question and hidden check has a known answer; no platform task has one', () => {
    for (const item of [...TEST_SEED, ...HIDDEN_SEED]) expect(item.answer, item.key).not.toBeUndefined();
    for (const item of PLATFORM_SEED) expect(item.answer, item.key).toBeUndefined();
  });

  it('all three answer types are used in each set, and yes/no answers are not all the same', () => {
    for (const [name, items] of ALL) {
      expect(new Set(items.map((i) => i.type)), name).toEqual(new Set(['yes_no', 'choice', 'number']));
    }
    for (const items of [TEST_SEED, HIDDEN_SEED]) {
      const yesNo = items.filter((i) => i.type === 'yes_no').map((i) => i.answer);
      expect(yesNo).toContain(true);
      expect(yesNo).toContain(false);
      // Not guessable by always tapping the same button: neither side is more than two thirds.
      const yes = yesNo.filter((a) => a === true).length;
      expect(yes / yesNo.length).toBeGreaterThanOrEqual(1 / 3);
      expect(yes / yesNo.length).toBeLessThanOrEqual(2 / 3);
    }
  });

  it('our own tasks are standing questions for one person each; the others are not', () => {
    seedAll();
    for (const t of rows<{ kind: string; standing: number; workers_needed: number }>('SELECT kind, standing, workers_needed FROM tasks')) {
      expect([t.standing, t.workers_needed]).toEqual([t.kind === 'platform' ? 1 : 0, 1]);
    }
  });

  // The known answers of counting questions, worked out again here by counting, not by trusting data.ts.
  it('counting questions: the known answer equals a fresh count', () => {
    const emojiOf: Record<string, string> = { apples: '🍎', bananas: '🍌', cars: '🚗', stars: '⭐', balloons: '🎈' };
    let checked = 0;
    for (const item of [...TEST_SEED, ...HIDDEN_SEED]) {
      const many = /^How many (\w+) are in this line\?$/.exec(item.question);
      if (many) {
        const emoji = emojiOf[many[1]!];
        expect(emoji, `${item.key}: add "${many[1]}" to this test`).toBeTruthy();
        expect(item.context!.split(' ').filter((x) => x === emoji).length, item.key).toBe(item.answer);
        checked += 1;
      }
      const word = /^How many times does the word "(\w+)" appear in this line\?$/.exec(item.question);
      if (word) {
        expect(item.context!.split(', ').filter((x) => x === word[1]).length, item.key).toBe(item.answer);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(7);
  });

  it('"are these two lines the same" questions: the known answer equals a fresh comparison', () => {
    let checked = 0;
    for (const item of [...TEST_SEED, ...HIDDEN_SEED]) {
      if (item.question !== 'Are these two lines exactly the same?') continue;
      const [a, b] = item.context!.split('\n').map((l) => l.replace(/^Line \d: /, ''));
      expect(a === b, item.key).toBe(item.answer);
      checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(3);
  });

  it('price questions: the known answer equals the sum', () => {
    const find = (key: string) => [...TEST_SEED, ...HIDDEN_SEED].find((i) => i.key === key)!;
    expect(find('test-08').answer).toBe(10 * 3);
    expect(find('hidden-09').answer).toBe(15 * 2);
  });

  it('"natural or scrambled" pairs: the scrambled one has the same words as its natural partner', () => {
    const words = (s: string) => s.toLowerCase().replace(/[.,।]/g, '').split(/\s+/).sort().join(' ');
    const pairs: [string, string][] = [
      ['hidden-01', 'hidden-02'],
      ['hidden-03', 'hidden-04'],
      ['hidden-22', 'hidden-23'],
      ['hidden-27', 'hidden-28'],
      ['hidden-29', 'hidden-30'],
      ['hidden-31', 'hidden-32'],
    ];
    const find = (key: string) => HIDDEN_SEED.find((i) => i.key === key)!;
    for (const [natural, scrambled] of pairs) {
      expect(find(natural).answer).toBe(true);
      expect(find(scrambled).answer).toBe(false);
      expect(words(find(scrambled).context!), scrambled).toBe(words(find(natural).context!));
      expect(find(scrambled).context).not.toBe(find(natural).context);
    }
  });

  it('nothing asks for typed text', () => {
    for (const [, items] of ALL) {
      for (const item of items) expect(`${item.question} ${item.context ?? ''}`, item.key).not.toMatch(/\b(type|write|explain|describe|translate)\b/i);
    }
  });
});

describe('languages of seed items', () => {
  it('Hindi in English letters (Hinglish) is tagged Hindi, plain English is not tagged', () => {
    const byKey = new Map([...HIDDEN_SEED, ...PLATFORM_SEED].map((i) => [i.key, i]));
    const item = (question: string, context?: string): SeedItem => ({ key: 'x', type: 'yes_no', question, ...(context ? { context } : {}) });
    expect(languageOf(item('Does this message sound natural?', 'Ek samosa 12 rupaye ka hai.'))).toBe('hi');
    expect(languageOf(item('Someone texts: "Thoda late ho jaunga." What do they mean?'))).toBe('hi');
    expect(languageOf(item('Does this Swahili sentence sound natural?', 'Nitakupigia simu jioni.'))).toBe('sw');
    expect(languageOf(item('Is this right?', 'سأتصل بك بعد الاجتماع.'))).toBe('ar');
    expect(languageOf(item('Meet me on Main Street?'))).toBeUndefined();
    for (const key of ['hidden-01', 'hidden-17', 'platform-15', 'platform-51', 'platform-64']) expect(languageOf(byKey.get(key)!), key).toBeUndefined();
    for (const [key, code] of [['hidden-27', 'es'], ['hidden-29', 'pt'], ['hidden-31', 'id'], ['platform-60', 'ar'], ['platform-63', 'yo']] as const) {
      expect(languageOf(byKey.get(key)!), key).toBe(code);
    }
  });

  it('is not about one country: several languages, and no single currency named', () => {
    const langs = new Set([...HIDDEN_SEED, ...PLATFORM_SEED].map(languageOf).filter(Boolean));
    expect(langs.size).toBeGreaterThanOrEqual(10);
    const all = JSON.stringify([...TEST_SEED, ...HIDDEN_SEED, ...PLATFORM_SEED]);
    expect(all).not.toMatch(/rupee|₹|dollar|\$\d/i);
  });
});

describe('retired platform items', () => {
  it('are no longer seeded, and are never reused as keys', () => {
    const keys = new Set([...TEST_SEED, ...HIDDEN_SEED, ...PLATFORM_SEED].map((i) => i.key));
    for (const key of [...RETIRED_PLATFORM_KEYS, ...RETIRED_HIDDEN_KEYS]) expect(keys.has(key), key).toBe(false);
  });

  it('an open unanswered one is cancelled; one with an answer keeps its state', () => {
    const insert = getDb().prepare(
      "INSERT INTO tasks (id, kind, question, answer_type, price, workers_needed, state, created_at, coin) VALUES (?, 'platform', 'Old item, retired?', 'number', 1, 1, 'open', 1, 'ckb')",
    );
    const [first, second] = RETIRED_PLATFORM_KEYS.map(seedTaskId);
    insert.run(first);
    insert.run(second);
    getDb().prepare("UPDATE tasks SET state = 'answered' WHERE id = ?").run(second);
    seedAll();
    expect(row<{ state: string }>('SELECT state FROM tasks WHERE id = ?', first)?.state).toBe('cancelled');
    expect(row<{ state: string }>('SELECT state FROM tasks WHERE id = ?', second)?.state).toBe('answered');
  });
});

describe('seedAll', () => {
  it('puts every item into the database with the right kind, price and known answer', () => {
    const s = seedAll();
    expect(s).toEqual({ test: TEST_SEED.length, hidden: HIDDEN_SEED.length, platform: PLATFORM_SEED.length, added: TEST_SEED.length + HIDDEN_SEED.length + PLATFORM_SEED.length });
    const count = (kind: string) => row<{ n: number }>('SELECT COUNT(*) AS n FROM tasks WHERE kind = ?', kind).n;
    expect([count('test'), count('golden'), count('platform'), count('ai')]).toEqual([TEST_SEED.length, HIDDEN_SEED.length, PLATFORM_SEED.length, 0]);
    expect(row<{ n: number }>("SELECT COUNT(*) AS n FROM known_answers WHERE use = 'test'").n).toBe(TEST_SEED.length);
    expect(row<{ n: number }>("SELECT COUNT(*) AS n FROM known_answers WHERE use = 'hidden'").n).toBe(HIDDEN_SEED.length);
    expect(row<{ n: number }>("SELECT COUNT(*) AS n FROM known_answers k JOIN tasks t ON t.id = k.task_id WHERE t.kind = 'platform'").n).toBe(0);

    for (const t of rows<{ kind: string; answer_type: 'yes_no' | 'choice' | 'number'; price: number; state: string; workers_needed: number; min_level: number }>('SELECT * FROM tasks')) {
      expect(t.state).toBe('open');
      const times = TRUST_LEVELS.find((l) => l.level === t.min_level)!.payTimes; // better-paid tasks pay a multiple
      expect(t.price).toBe(t.kind === 'test' ? 0 : COINS.ckb.prices[t.answer_type] * times);
      expect(t.workers_needed).toBe(1);
    }
    const item = HIDDEN_SEED.find((i) => i.type === 'choice')!;
    const stored = row<{ question: string; options: string; answer: string }>(
      'SELECT t.question, t.options, k.answer FROM tasks t JOIN known_answers k ON k.task_id = t.id WHERE t.id = ?',
      seedTaskId(item.key),
    );
    expect(stored).toEqual({ question: item.question, options: JSON.stringify(item.options), answer: JSON.stringify(item.answer) });
  });

  it('running it again adds nothing and changes nothing', () => {
    seedAll();
    const before = JSON.stringify([rows('SELECT * FROM tasks ORDER BY id'), rows('SELECT * FROM known_answers ORDER BY task_id')]);
    const again = seedAll();
    expect(again.added).toBe(0);
    expect(JSON.stringify([rows('SELECT * FROM tasks ORDER BY id'), rows('SELECT * FROM known_answers ORDER BY task_id')])).toBe(before);
  });

  it('running it again keeps what happened to a task since (state and result)', () => {
    seedAll();
    const id = seedTaskId(PLATFORM_SEED[0]!.key);
    getDb().prepare("UPDATE tasks SET state = 'cancelled', result = 'true', question = 'old wording' WHERE id = ?").run(id);
    seedAll();
    expect(row<object>('SELECT state, result, question FROM tasks WHERE id = ?', id)).toEqual({ state: 'cancelled', result: 'true', question: PLATFORM_SEED[0]!.question });
  });

  it('opens one of our own questions again if an older version had closed it', () => {
    seedAll();
    const id = seedTaskId(PLATFORM_SEED[0]!.key);
    getDb().prepare("UPDATE tasks SET state = 'answered', standing = 0 WHERE id = ?").run(id);
    seedAll();
    expect(row<object>('SELECT state, standing FROM tasks WHERE id = ?', id)).toEqual({ state: 'open', standing: 1 });
  });

  it('task ids look like any other task id and do not give the kind away', () => {
    const ids = [...TEST_SEED, ...HIDDEN_SEED, ...PLATFORM_SEED].map((i) => seedTaskId(i.key));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^t_[A-Za-z0-9_-]{12}$/);
      expect(id).not.toMatch(/seed|test|hidden|golden|platform/i);
    }
  });
});

describe('the seeded questions through the real routes', () => {
  it('a new worker passes the test with the seeded right answers', async () => {
    seedAll();
    const app = buildApp();
    const w = await registerWorker(app);
    const t = (await (await app.request('/api/worker/test', { headers: auth(w.token) })).json()) as TestGetRes;
    const byId = new Map(TEST_SEED.map((i) => [seedTaskId(i.key), i]));
    expect(t.questions).toHaveLength(3);
    const answers = t.questions.map((q) => ({ taskId: q.id, value: byId.get(q.id)!.answer }));
    const res = (await (await app.request('/api/worker/test', json({ answers }, auth(w.token)))).json()) as TestPostRes;
    expect(res).toMatchObject({ passed: true, correct: 3, total: 3 });
  });

  it('a new person sees every normal platform task plus 1 hidden check per 4, and no test question', async () => {
    seedAll();
    const app = buildApp();
    const w = await readyWorker(app);
    // Someone who speaks every language our seed tasks use sees all of them (set directly: more than the 6 a person may pick).
    getDb().prepare('UPDATE workers SET languages = ? WHERE id = ?').run(JSON.stringify(LANGUAGE_CODES), w.id);
    const { tasks } = (await (await app.request('/api/worker/tasks', { headers: auth(w.token) })).json()) as TasksRes;
    const hiddenIds = new Set(HIDDEN_SEED.map((i) => seedTaskId(i.key)));
    const testIds = new Set(TEST_SEED.map((i) => seedTaskId(i.key)));
    expect(tasks.filter((t) => testIds.has(t.id))).toEqual([]);
    const open = PLATFORM_SEED.filter((i) => i.level === undefined).length;
    expect(tasks.filter((t) => hiddenIds.has(t.id))).toHaveLength(Math.ceil(open / 4));
    expect(tasks).toHaveLength(open + Math.ceil(open / 4));
  });

  it('better-paid tasks stay locked until a good record opens them, then they come first', async () => {
    seedAll();
    const app = buildApp();
    const w = await readyWorker(app);
    const list = async () => (await (await app.request('/api/worker/tasks', { headers: auth(w.token) })).json()) as TasksRes;
    const level2 = PLATFORM_SEED.filter((i) => i.level === 2).map((i) => seedTaskId(i.key));
    const level3 = PLATFORM_SEED.filter((i) => i.level === 3).map((i) => seedTaskId(i.key));
    const start = (id: string) => app.request(`/api/worker/tasks/${id}/start`, json({}, auth(w.token)));

    const before = await list();
    expect(before.levelHidden).toBe(level2.length + level3.length);
    const refused = await start(level2[0]!);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'level_locked' });

    // Ten good answers to real work.
    for (const item of PLATFORM_SEED.filter((i) => i.type === 'yes_no' && i.level === undefined && languageOf(i) === undefined).slice(0, 10)) {
      await start(seedTaskId(item.key));
      await app.request(`/api/worker/tasks/${seedTaskId(item.key)}/answer`, json({ value: true }, auth(w.token)));
    }
    const after = await list();
    expect(after.levelHidden).toBe(level3.length);
    // An overdue hidden check may sit on top of the list; leaving checks aside, the earned tasks lead.
    const checks = new Set(HIDDEN_SEED.map((i) => seedTaskId(i.key)));
    const normal = after.tasks.filter((t) => !checks.has(t.id));
    expect(normal.slice(0, level2.length).map((t) => t.id).sort()).toEqual([...level2].sort());
    expect(normal[0]).toMatchObject({ level: 2 });
    expect((await start(level2[0]!)).status).toBe(200);
    expect((await start(level3[0]!)).status).toBe(409);
  });

  it('one of our questions stays for the next person: each answers it once and is paid', async () => {
    seedAll();
    const app = buildApp();
    const item = PLATFORM_SEED.find((i) => i.type === 'yes_no' && languageOf(i) === undefined)!;
    const id = seedTaskId(item.key);
    const people = [await readyWorker(app), await readyWorker(app), await readyWorker(app)];
    for (const w of people) {
      expect((await app.request(`/api/worker/tasks/${id}/start`, json({}, auth(w.token)))).status).toBe(200);
    }
    // All three hold it at the same time, and all three can answer: nobody takes it away from another.
    for (const w of people) {
      const res = await app.request(`/api/worker/tasks/${id}/answer`, json({ value: true }, auth(w.token)));
      expect(await res.json()).toMatchObject({ check: 'passed' });
    }
    expect(row<{ state: string }>('SELECT state FROM tasks WHERE id = ?', id).state).toBe('open');
    expect(row<{ n: number }>('SELECT COUNT(*) AS n FROM payments WHERE task_id = ?', id).n).toBe(3);
    const again = await app.request(`/api/worker/tasks/${id}/start`, json({}, auth(people[0]!.token)));
    expect(again.status).toBe(409);
  });
});
