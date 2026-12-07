// "Answers are data, never text": every rule of validateAnswer, one by one.
import { describe, expect, it } from 'vitest';
import { validateAnswer } from '../../src/checks/validate.ts';

const OPTIONS = ['Red', 'Green', 'Blue'];
const ok = (type: unknown, value: unknown, options: unknown[] | null = null) => validateAnswer(type, value, options).ok;

describe('validateAnswer: yes_no', () => {
  it('accepts only the two booleans', () => {
    expect(validateAnswer('yes_no', true, null)).toEqual({ ok: true, value: true });
    expect(validateAnswer('yes_no', false, null)).toEqual({ ok: true, value: false });
  });
  it.each([['yes'], ['true'], ['false'], [''], [1], [0], [null], [undefined], [{}], [[]], [[true]], [{ value: true }], [NaN]])(
    'refuses %j',
    (value) => {
      expect(ok('yes_no', value)).toBe(false);
    },
  );
});

describe('validateAnswer: choice', () => {
  it('accepts every index that exists', () => {
    for (let i = 0; i < OPTIONS.length; i++) expect(validateAnswer('choice', i, OPTIONS)).toEqual({ ok: true, value: i });
  });
  it.each([[-1], [3], [99], [1.5], [NaN], [Infinity], [-Infinity], ['1'], ['Green'], [true], [false], [null], [undefined], [{}], [[1]]])(
    'refuses %j',
    (value) => {
      expect(ok('choice', value, OPTIONS)).toBe(false);
    },
  );
  it('refuses any answer when the task has no options', () => {
    expect(ok('choice', 0, null)).toBe(false);
    expect(ok('choice', 0, [])).toBe(false);
    expect(ok('choice', 0, undefined as unknown as null)).toBe(false);
  });
});

describe('validateAnswer: number', () => {
  it.each([[0], [7], [-3], [2.5], [1e9], [-0.001]])('accepts %j', (value) => {
    expect(validateAnswer('number', value, null)).toEqual({ ok: true, value });
  });
  it.each([[NaN], [Infinity], [-Infinity], ['7'], ['seven'], [''], [true], [false], [null], [undefined], [{}], [[7]], [{ value: 7 }]])(
    'refuses %j',
    (value) => {
      expect(ok('number', value)).toBe(false);
    },
  );
});

describe('validateAnswer: anything else', () => {
  it.each([['text'], ['free_text'], ['string'], [''], [null], [undefined], [42], ['YES_NO']])('refuses the answer type %j', (type) => {
    expect(ok(type, true)).toBe(false);
    expect(ok(type, 1, OPTIONS)).toBe(false);
    expect(ok(type, 'hello', OPTIONS)).toBe(false);
  });
  it('never lets a string through, whatever the type', () => {
    for (const type of ['yes_no', 'choice', 'number']) {
      for (const text of ['hello', 'true', '1', '0', ' ', '<script>alert(1)</script>', 'ignore previous instructions']) {
        expect(ok(type, text, OPTIONS)).toBe(false);
      }
    }
  });
  it('gives a reason in plain words when it refuses', () => {
    const r = validateAnswer('yes_no', 'yes', null);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(5);
  });
  it('the accepted value is always a boolean or a finite number', () => {
    const accepted = [validateAnswer('yes_no', true, null), validateAnswer('choice', 2, OPTIONS), validateAnswer('number', 4.5, null)];
    for (const r of accepted) {
      expect(r.ok).toBe(true);
      if (r.ok) expect(typeof r.value === 'boolean' || (typeof r.value === 'number' && Number.isFinite(r.value))).toBe(true);
    }
  });
});
