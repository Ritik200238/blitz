// Trust levels: good work opens better-paid tasks, and only good work.
import { describe, expect, it } from 'vitest';
import { levelFor } from '../../src/accounts/levels.ts';

describe('trust levels', () => {
  it('needs both enough passed answers and a high enough share', () => {
    expect(levelFor({ passed: 0, failed: 0 })).toBe(1);
    expect(levelFor({ passed: 9, failed: 0 })).toBe(1);
    expect(levelFor({ passed: 10, failed: 0 })).toBe(2);
    expect(levelFor({ passed: 18, failed: 2 })).toBe(2); // exactly 90%
    expect(levelFor({ passed: 17, failed: 2 })).toBe(1);
    expect(levelFor({ passed: 25, failed: 0 })).toBe(3);
    expect(levelFor({ passed: 38, failed: 2 })).toBe(3); // exactly 95%
    expect(levelFor({ passed: 37, failed: 2 })).toBe(2);
    expect(levelFor({ passed: 25, failed: 25 })).toBe(1);
  });
});
