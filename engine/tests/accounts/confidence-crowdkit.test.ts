// Our confidence maths against Toloka's own library, crowd-kit, on the same answers.
// tests/fixtures/crowdkit/make_fixture.py made the reference file: for 220 made-up tasks (2, 4 and 6 possible
// answers) it holds the skills and priors crowd-kit's OneCoinDawidSkene found and the chance crowd-kit's E-step
// gives every answer. rankAnswers gets the same votes, skills and priors and must give the same chances.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { rankAnswers, valueKey } from '../../src/checks/confidence.ts';

interface Reference {
  madeWith: string;
  datasets: {
    classes: number;
    skills: Record<string, number>;
    priors: Record<string, number>;
    tasks: { votes: { worker: string; label: number }[]; probas: Record<string, number> }[];
  }[];
}
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'crowdkit', 'crowdkit-reference.json');
const ref = JSON.parse(fs.readFileSync(file, 'utf8')) as Reference;
/** crowd-kit keeps every chance inside [1e-5, 1 - 1e-5] (its _EPS); the same is done to the skills given to ours. */
const EPS = 1e-5;
const clip = (x: number) => Math.min(1 - EPS, Math.max(EPS, x));

describe(`same numbers as ${ref.madeWith}`, () => {
  it.each(ref.datasets.map((d) => [d.classes, d] as const))('%i possible answers', (classes, d) => {
    const priors = new Map(Object.entries(d.priors).map(([label, p]) => [valueKey(Number(label)), p]));
    let checked = 0;
    let worst = 0;
    let exactTasks = 0;
    let worstExact = 0;
    for (const task of d.tasks) {
      const votes = task.votes.map((v) => {
        const s = clip(d.skills[v.worker]!);
        // crowd-kit clips the wrong-answer chance (1 - s) / (K - 1) too; with K - 1 of them that moves s a hair.
        const wrong = clip((1 - s) / (classes - 1));
        return { value: v.label, skill: s, wrong };
      });
      // Only tasks where no clipping bites compare exactly; the others are within crowd-kit's own EPS.
      const exact = votes.every((v) => Math.abs(v.wrong - (1 - v.skill) / (classes - 1)) < 1e-12);
      const ours = rankAnswers(votes, classes, { priors, clamp: false });
      if (exact) exactTasks += 1;
      for (const r of ours) {
        const theirs = task.probas[String(r.value)]!;
        const diff = Math.abs(r.p - theirs);
        worst = Math.max(worst, diff);
        if (exact) worstExact = Math.max(worstExact, diff);
        expect(diff, `task with votes ${JSON.stringify(task.votes)}`).toBeLessThan(exact ? 1e-9 : 1e-3);
        checked += 1;
      }
      // The answer we would pick is the one crowd-kit picks (when it is not a tie).
      const theirTop = Object.entries(task.probas).sort((a, b) => b[1] - a[1]);
      if (ours.length > 0 && theirTop.length > 1 && theirTop[0]![1] - theirTop[1]![1] > 1e-6 && task.votes.some((v) => String(v.label) === theirTop[0]![0])) {
        expect(String(ours[0]!.value)).toBe(theirTop[0]![0]);
      }
    }
    expect(checked).toBeGreaterThan(d.tasks.length - 1);
    expect(worst).toBeLessThan(1e-3);
    // Most tasks compare to nine decimal places, not only to crowd-kit's rounding.
    expect(exactTasks).toBeGreaterThan(d.tasks.length / 2);
    expect(worstExact).toBeLessThan(1e-12);
  });
});
