// Mixing hidden checks into the list: about 1 in 5, stable, and not avoidable by always taking the top task.
import { describe, expect, it } from 'vitest';
import { HIDDEN_CHECK_EVERY } from '../../src/contract.ts';
import { dueAfter, hiddenChecksWanted, mixTaskList, stablePlace, type Mixable } from '../../src/checks/mix.ts';

const tasks = (kind: string, n: number, prefix = kind): Mixable[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, kind, created_at: 1000 + i }));
const ids = (l: Mixable[]) => l.map((t) => t.id);

describe('hiddenChecksWanted', () => {
  it('is one per 4 normal tasks (1 in 5 of the list), never more than there are', () => {
    expect(HIDDEN_CHECK_EVERY).toBe(5);
    expect(hiddenChecksWanted(4, 20)).toBe(1);
    expect(hiddenChecksWanted(8, 20)).toBe(2);
    expect(hiddenChecksWanted(9, 20)).toBe(3);
    expect(hiddenChecksWanted(40, 20)).toBe(10);
    expect(hiddenChecksWanted(40, 3)).toBe(3);
    expect(hiddenChecksWanted(40, 0)).toBe(0);
  });
  it('keeps one in the list even when there are no normal tasks', () => {
    expect(hiddenChecksWanted(0, 20)).toBe(1);
    expect(hiddenChecksWanted(0, 0)).toBe(0);
  });
});

describe('mixTaskList', () => {
  const real = tasks('platform', 40);
  const hidden = tasks('golden', 20);

  it('shows every normal task and 1 hidden check per 4 of them', () => {
    const list = mixTaskList('w_1', real, hidden, 0);
    expect(list.filter((t) => t.kind === 'platform')).toHaveLength(40);
    expect(list.filter((t) => t.kind === 'golden')).toHaveLength(10);
    expect(new Set(ids(list)).size).toBe(50);
  });

  it('gives the same list every time for the same worker (no reshuffle), whatever order the rows come in', () => {
    const a = ids(mixTaskList('w_1', real, hidden, 0));
    const b = ids(mixTaskList('w_1', [...real].reverse(), [...hidden].reverse(), 0));
    expect(b).toEqual(a);
  });

  it('gives different workers different lists and different hidden checks', () => {
    const a = mixTaskList('w_1', real, hidden, 0);
    const b = mixTaskList('w_2', real, hidden, 0);
    expect(ids(b)).not.toEqual(ids(a));
    const pick = (l: Mixable[]) => ids(l.filter((t) => t.kind === 'golden')).sort().join();
    expect(pick(b)).not.toEqual(pick(a));
  });

  it('removing a task does not move the others around', () => {
    const before = ids(mixTaskList('w_1', real, hidden, 0));
    // Remove a multiple of 4 so the number of hidden checks wanted stays the same.
    const gone = new Set(['platform3', 'platform17', 'platform20', 'platform33']);
    const after = ids(mixTaskList('w_1', real.filter((t) => !gone.has(t.id)), hidden.slice().reverse(), 0));
    expect(after.length).toBeGreaterThanOrEqual(before.length - 5);
    // Every task still listed keeps its order relative to every other task still listed.
    const stillThere = new Set(after);
    expect(after).toEqual(before.filter((id) => stillThere.has(id)));
  });

  it('spreads hidden checks through the list instead of bunching them at the start', () => {
    // Over many workers, a hidden check should be as likely in the second half as in the first.
    let firstHalf = 0;
    let total = 0;
    for (let w = 0; w < 200; w++) {
      const list = mixTaskList(`w_${w}`, real, hidden, 0);
      list.forEach((t, i) => {
        if (t.kind !== 'golden') return;
        total += 1;
        if (i < list.length / 2) firstHalf += 1;
      });
    }
    expect(total).toBe(2000);
    expect(firstHalf / total).toBeGreaterThan(0.4);
    expect(firstHalf / total).toBeLessThan(0.6);
  });

  it('puts AI tasks first, oldest first', () => {
    const ai = [
      { id: 'ai_new', kind: 'ai', created_at: 5000 },
      { id: 'ai_old', kind: 'ai', created_at: 100 },
    ];
    const list = mixTaskList('w_1', [...real, ...ai], hidden, 0);
    expect(ids(list).slice(0, 2)).toEqual(['ai_old', 'ai_new']);
  });

  it('once a worker is due a check, it goes on top (even above AI tasks), and only it moves', () => {
    const ai = [{ id: 'ai_1', kind: 'ai', created_at: 1 }];
    const notDue = mixTaskList('w_1', [...real, ...ai], hidden, 0);
    expect(notDue[0]!.id).toBe('ai_1');
    const next = notDue.find((t) => t.kind === 'golden')!;
    const due = mixTaskList('w_1', [...real, ...ai], hidden, dueAfter('w_1', next.id));
    expect(due[0]!.id).toBe(next.id);
    expect(due[1]!.id).toBe('ai_1');
    expect(ids(due.slice(1))).toEqual(ids(notDue).filter((id) => id !== next.id));
    expect(mixTaskList('w_1', [...real, ...ai], hidden, dueAfter('w_1', next.id) - 1)[0]!.id).toBe('ai_1');
  });

  it('"due" is not one fixed number: it differs by worker and check, stays 2 to 6, and is 4 on average', () => {
    const values = Array.from({ length: 2000 }, (_, i) => dueAfter(`w_${i}`, `g_${i % 7}`));
    expect(Math.min(...values)).toBe(2);
    expect(Math.max(...values)).toBe(2 * (HIDDEN_CHECK_EVERY - 1) - 2);
    expect(new Set(values).size).toBe(5);
    expect(values.reduce((a, b) => a + b, 0) / values.length).toBeCloseTo(HIDDEN_CHECK_EVERY - 1, 0);
    expect(dueAfter('w_1', 'g_1')).toBe(dueAfter('w_1', 'g_1')); // stable between polls
  });

  it('a worker who always takes the top task meets a hidden check at least every 7th task, about every 5th on average', () => {
    let checks = 0;
    let tasks = 0;
    for (const workerId of ['w_a', 'w_b', 'w_c', 'w_d', 'w_e', 'w_f', 'w_g', 'w_h']) {
      let realLeft = [...real];
      let hiddenLeft = [...hidden];
      let since = 0;
      let longestRun = 0;
      for (let step = 0; step < 45; step++) {
        const top = mixTaskList(workerId, realLeft, hiddenLeft, since)[0];
        if (!top) break;
        tasks += 1;
        if (top.kind === 'golden') {
          hiddenLeft = hiddenLeft.filter((t) => t.id !== top.id);
          since = 0;
          checks += 1;
        } else {
          realLeft = realLeft.filter((t) => t.id !== top.id);
          since += 1;
          longestRun = Math.max(longestRun, since);
        }
      }
      expect(longestRun).toBeLessThanOrEqual(2 * (HIDDEN_CHECK_EVERY - 1) - 2);
    }
    expect(checks / tasks).toBeGreaterThan(0.12);
  });

  it('with no normal tasks, shows one hidden check at a time', () => {
    const list = mixTaskList('w_1', [], hidden, 0);
    expect(list).toHaveLength(1);
    expect(list[0]!.kind).toBe('golden');
    expect(mixTaskList('w_1', [], [], 0)).toEqual([]);
  });

  it('stablePlace is a fixed number in [0, 1)', () => {
    const p = stablePlace('w_1', 't_1', 'place');
    expect(p).toBe(stablePlace('w_1', 't_1', 'place'));
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThan(1);
    expect(stablePlace('w_1', 't_1', 'pick')).not.toBe(p);
  });
});

describe('human-only work first (plan C4)', () => {
  it('puts AI photo and near-a-place tasks ahead of other AI tasks, oldest first within each', () => {
    const ai: Mixable[] = [
      { id: 'text-old', kind: 'ai', created_at: 1 },
      { id: 'photo', kind: 'ai', created_at: 5, photo: 1 },
      { id: 'near', kind: 'ai', created_at: 3, photo: 0, near_lat: 6.45 },
      { id: 'text-new', kind: 'ai', created_at: 9 },
    ];
    expect(ids(mixTaskList('seed', [...ai, ...tasks('platform', 3)], [], 0)).slice(0, 4)).toEqual(['near', 'photo', 'text-old', 'text-new']);
  });
});
