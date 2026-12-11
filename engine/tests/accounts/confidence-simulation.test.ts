// The claims the README makes about "buy until sure", kept true by a test. Same code as
// scripts/simulate-confidence.ts (made-up people with a true skill the engine never sees; fixed seed).
import { describe, expect, it } from 'vitest';
import { CROWDS, simulate } from '../../scripts/simulate-confidence.ts';

const run = (crowd: number, classes: number, need: number) => simulate(CROWDS[crowd]!, { classes, questions: 6000, seed: 7, need });
const [CAREFUL, MIXED, GUESSERS, WEAK] = [0, 1, 2, 3];

describe('buy until sure against 3 people and a majority', () => {
  it.each([[MIXED, 2], [GUESSERS, 2], [MIXED, 4], [GUESSERS, 4], [WEAK, 4]])('crowd %i, %i possible answers: more often right', (crowd, classes) => {
    const o = run(crowd, classes, 0.9);
    expect(o.sure!.accuracy).toBeGreaterThan(o.three!.accuracy + 0.03);
  });
  it('a careful crowd: the 90% asked for is met with fewer than half the people', () => {
    const o = run(CAREFUL, 2, 0.9);
    expect(o.sure!.accuracy).toBeGreaterThan(0.9);
    expect(o.sure!.asked).toBeLessThan(o.three!.asked / 2);
  });
  it('a careful crowd at 95%: as often right as the majority of 3, for fewer people', () => {
    const o = run(CAREFUL, 2, 0.95);
    expect(o.sure!.accuracy).toBeGreaterThan(o.three!.accuracy - 0.01);
    expect(o.sure!.asked).toBeLessThan(o.three!.asked - 0.5);
  });
  it('a question never ends without an answer more often than with the majority of 3', () => {
    for (const crowd of [CAREFUL, MIXED, GUESSERS, WEAK]) {
      const o = run(crowd, 4, 0.9);
      expect(o.sure!.noAnswer).toBeLessThanOrEqual(o.three!.noAnswer);
    }
  });
});

describe('the confidence we report is honest', () => {
  it.each([[CAREFUL, 2], [MIXED, 2], [GUESSERS, 2], [CAREFUL, 4], [MIXED, 4], [GUESSERS, 4], [WEAK, 4]])(
    'crowd %i, %i possible answers: what we tell the AI is within 2 points of how often it is right',
    (crowd, classes) => {
      const o = run(crowd, classes, 0.9);
      expect(Math.abs(o.sure!.toldConfidence! - o.sure!.accuracy)).toBeLessThan(0.02);
    },
  );
  it('known weak spot, said plainly: a weak crowd on yes/no questions is told about 3 points too much', () => {
    const o = run(WEAK, 2, 0.9);
    const over = o.sure!.toldConfidence! - o.sure!.accuracy;
    expect(over).toBeGreaterThan(0);
    expect(over).toBeLessThan(0.05);
    // ...and it says so itself: the target is marked as not reached on a large share of those questions.
    expect(o.sure!.reached!).toBeLessThan(0.7);
  });
});
