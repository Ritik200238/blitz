// The most a plain (majority) question can pay, checked against every order its answers can come in: the same
// rule the engine settles with (checks/agreement.ts decideAgreement), one answer at a time.
import { describe, expect, it } from 'vitest';
import { decideAgreement, maxWorkersFor } from '../../src/checks/agreement.ts';
import { mostPaidFor, type AnswerValue } from '../../src/contract.ts';

/** The largest number of answers any order of answers ends up paying. Values are drawn from `options`. */
function worstCase(workers: number, options: AnswerValue[]): number {
  let most = 0;
  const walk = (answers: AnswerValue[]) => {
    const d = decideAgreement(answers, workers);
    if (d.status === 'agreed') {
      most = Math.max(most, answers.filter((v) => v === d.winner).length);
      return;
    }
    if (d.status === 'no_agreement') return;
    if (answers.length >= maxWorkersFor(workers)) throw new Error('asked past the cap');
    for (const v of options) walk([...answers, v]);
  };
  walk([]);
  return most;
}

describe('the most a plain question can pay', () => {
  // 5 values cover every split: past 4 people the cap is the question's own size and it decides only when all are in.
  const many = [0, 1, 2, 3, 4];
  for (const workers of [1, 2, 3, 4, 5, 6, 7]) {
    it(`${workers} people: yes/no and choice/number`, () => {
      expect(mostPaidFor(workers, 'yes_no')).toBe(workers === 1 ? 1 : worstCase(workers, [true, false]));
      if (workers > 1) {
        expect(mostPaidFor(workers, 'choice')).toBe(worstCase(workers, many));
        expect(mostPaidFor(workers, 'number')).toBe(worstCase(workers, many));
      }
    }, 30_000);
  }
  it('a 2-person choice can pay 3; a 3-person one never more than 3', () => {
    expect(mostPaidFor(2, 'choice')).toBe(3);
    expect(mostPaidFor(3, 'choice')).toBe(3);
    expect(mostPaidFor(2, 'yes_no')).toBe(2);
  });
});
