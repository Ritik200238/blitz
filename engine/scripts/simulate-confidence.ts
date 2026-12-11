// Is "buy until sure" really better than asking 3 people and taking the majority? A simulation with known right
// answers, using the engine's own code for every decision (checks/confidence.ts, checks/skill.ts, checks/agreement.ts).
//
//   npx tsx scripts/simulate-confidence.ts            prints the table in the README
//   npx tsx scripts/simulate-confidence.ts --sweep    how sure we said vs how often right, for SKILL_RULES.personWeight
//                                                     5, 10, 16 and 25 (why it is 16: contract.ts SKILL_RULES)
//
// Like the engine, it decides after every answer. The engine also lets the next people start while it waits
// (accounts/tasks.ts slotFree), so at close a person or two may still be working: those are paid our small
// screened-out fee by our server, never by the AI, and are not in "people paid" here. Skills are learned from
// CHECKS hidden checks each and stay fixed during a run.
//
// What is made up: the people. Each has a true skill (the chance their answer is right) that the engine never sees.
// What the engine sees is what it sees in real life: how each person did on `CHECKS` hidden checks. From that it
// estimates their skill, exactly as in production. Fixed seed, so the numbers are the same on every run.
import { decideAgreement } from '../src/checks/agreement.ts';
import { decideConfidence, type Vote } from '../src/checks/confidence.ts';
import { crowdSkill, skillOf, type Evidence } from '../src/checks/skill.ts';
import { CONFIDENCE_RULES, MAJORITY_WORKERS, SKILL_RULES } from '../src/contract.ts';

/** Small seeded random number maker (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Crowd {
  name: string;
  /** True skill of one new person. */
  draw: (r: () => number) => number;
}
export const CROWDS: Crowd[] = [
  { name: 'Careful crowd (everyone right 85-95% of the time)', draw: (r) => 0.85 + 0.1 * r() },
  { name: 'Mixed crowd (60-95%)', draw: (r) => 0.6 + 0.35 * r() },
  { name: 'Mixed crowd, 1 in 5 just guessing', draw: (r) => (r() < 0.2 ? 0.5 : 0.6 + 0.35 * r()) },
  { name: 'Weak crowd (55-75%)', draw: (r) => 0.55 + 0.2 * r() },
];

export interface Outcome {
  /** Share of questions that ended with the right answer (a question with no agreed answer counts as not right). */
  accuracy: number;
  /** Share of questions that ended with no answer at all. */
  noAnswer: number;
  /** People asked, and people paid (only those who gave the agreed answer are paid), per question. */
  asked: number;
  paid: number;
  /** Only for "buy until sure": the confidence we told the AI, on average, and how often those answers were right. */
  toldConfidence?: number;
  reached?: number;
}

const PEOPLE = 400;
const CHECKS = 20;

export function simulate(crowd: Crowd, opts: { classes: number; questions: number; seed: number; need?: number; maxWorkers?: number }): Record<string, Outcome> {
  const r = rng(opts.seed);
  const K = opts.classes;
  const answer = (skill: number, truth: number): number => {
    if (r() < skill) return truth;
    const wrong = Math.floor(r() * (K - 1));
    return wrong >= truth ? wrong + 1 : wrong;
  };
  // The people, and what the engine knows about each: their hidden checks.
  const people = Array.from({ length: PEOPLE }, () => {
    const skill = crowd.draw(r);
    let right = 0;
    for (let i = 0; i < CHECKS; i++) if (r() < skill) right += 1;
    return { skill, checks: { right, wrong: CHECKS - right } as Evidence };
  });
  const cap = SKILL_RULES.crowdPerPerson / CHECKS;
  const crowdEvidence = people.reduce((e, p) => ({ right: e.right + p.checks.right * cap, wrong: e.wrong + p.checks.wrong * cap }), { right: 0, wrong: 0 });
  const usual = crowdSkill(crowdEvidence, crowdEvidence);
  const known = people.map((p) => skillOf({ mineKind: p.checks, mineAll: p.checks, crowdKind: crowdEvidence, crowdAll: crowdEvidence }));

  const sum = () => ({ right: 0, none: 0, asked: 0, paid: 0, told: 0, reached: 0 });
  const one = sum();
  const three = sum();
  const sure = sum();
  const need = opts.need ?? 0.9;
  const maxWorkers = opts.maxWorkers ?? CONFIDENCE_RULES.maxWorkers;

  for (let q = 0; q < opts.questions; q++) {
    const truth = Math.floor(r() * K);
    // The same people, in the same order, for all three ways of asking.
    const order: number[] = [];
    while (order.length < maxWorkers) {
      const i = Math.floor(r() * PEOPLE);
      if (!order.includes(i)) order.push(i);
    }
    const given = order.map((i) => answer(people[i]!.skill, truth));

    // 1 person.
    one.asked += 1;
    one.paid += 1;
    if (given[0] === truth) one.right += 1;

    // 3 people, majority wins; up to 5 when there is no majority (the engine's rule today).
    for (let n = MAJORITY_WORKERS; ; n++) {
      const d = decideAgreement(given.slice(0, n), MAJORITY_WORKERS);
      if (d.status === 'ask_more') continue;
      three.asked += n;
      if (d.status === 'agreed') {
        three.paid += given.slice(0, n).filter((v) => v === d.winner).length;
        if (d.winner === truth) three.right += 1;
      } else three.none += 1;
      break;
    }

    // Buy until sure.
    for (let n = 1; ; n++) {
      const votes: Vote[] = given.slice(0, n).map((value, i) => ({ value, skill: known[order[i]!]! }));
      const d = decideConfidence(votes, { classes: K, need, maxWorkers, usualSkill: usual });
      if (d.status === 'ask_more' || d.status === 'wait') continue;
      sure.asked += n;
      if (d.status === 'agreed') {
        sure.paid += given.slice(0, n).filter((v) => v === d.winner).length;
        sure.told += d.confidence;
        if (d.reached) sure.reached += 1;
        if (d.winner === truth) sure.right += 1;
      } else sure.none += 1;
      break;
    }
  }
  const N = opts.questions;
  const out = (s: ReturnType<typeof sum>): Outcome => ({ accuracy: s.right / N, noAnswer: s.none / N, asked: s.asked / N, paid: s.paid / N });
  return {
    one: out(one),
    three: out(three),
    sure: { ...out(sure), toldConfidence: sure.told / Math.max(1, N - sure.none), reached: sure.reached / N },
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const num = (x: number) => x.toFixed(2);

function table(classes: number, need: number): string {
  const lines = [
    `| Crowd | Way of asking | Right answer | People asked | People paid | No answer |`,
    `|---|---|---|---|---|---|`,
  ];
  for (const crowd of CROWDS) {
    const o = simulate(crowd, { classes, questions: 20_000, seed: 7, need });
    lines.push(`| ${crowd.name} | 1 person | ${pct(o.one!.accuracy)} | ${num(o.one!.asked)} | ${num(o.one!.paid)} | ${pct(o.one!.noAnswer)} |`);
    lines.push(`| | 3 people, majority | ${pct(o.three!.accuracy)} | ${num(o.three!.asked)} | ${num(o.three!.paid)} | ${pct(o.three!.noAnswer)} |`);
    lines.push(
      `| | **Until ${Math.round(need * 100)}% sure** | **${pct(o.sure!.accuracy)}** | **${num(o.sure!.asked)}** | **${num(o.sure!.paid)}** | ${pct(o.sure!.noAnswer)} |`,
    );
    lines.push(`| | _what we told the AI_ | _${pct(o.sure!.toldConfidence!)} sure on average; target reached on ${pct(o.sure!.reached!)} of questions_ | | | |`);
  }
  return lines.join('\n');
}

/** How far the confidence we tell runs ahead of how often the answer is really right, per person weight. */
function sweep(): string {
  const rules = SKILL_RULES as { personWeight: number };
  const kept = rules.personWeight;
  const lines = ['| personWeight | ' + CROWDS.map((c) => c.name).join(' | ') + ' |', '|---|' + CROWDS.map(() => '---').join('|') + '|'];
  try {
    for (const w of [5, 10, 16, 25]) {
      rules.personWeight = w;
      const cells = CROWDS.map((crowd) => {
        const o = simulate(crowd, { classes: 2, questions: 20_000, seed: 7, need: 0.9 }).sure!;
        const realWhenAnswered = o.accuracy / Math.max(1e-9, 1 - o.noAnswer);
        return `said ${pct(o.toldConfidence!)}, right ${pct(realWhenAnswered)} (${((o.toldConfidence! - realWhenAnswered) * 100).toFixed(1)} pts), paid ${num(o.paid)}`;
      });
      lines.push(`| ${w} | ${cells.join(' | ')} |`);
    }
  } finally {
    rules.personWeight = kept;
  }
  return lines.join('\n');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/simulate-confidence.ts') && process.argv.includes('--sweep')) {
  console.log('## Yes/no, target 90%: how sure we said vs how often right, by person weight\n');
  console.log(sweep());
} else if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/simulate-confidence.ts')) {
  console.log('## Yes/no questions, target 90%\n');
  console.log(table(2, 0.9));
  console.log('\n## Yes/no questions, target 95%\n');
  console.log(table(2, 0.95));
  console.log('\n## Pick one of 4, target 90%\n');
  console.log(table(4, 0.9));
}
