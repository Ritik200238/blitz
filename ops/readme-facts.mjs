// Keeps the figures in README.md true. Each figure sits between markers, <!--f:name-->value<!--/f-->, and is
// counted here, never typed by hand:
//   tests-engine, tests-ai, tests-total   passing tests, counted by running the suites (vitest, JSON report)
//   e2e                                   live end-to-end scripts in app/tests/e2e/ (real browser, real Fiber)
//   paid, paid-people, paid-demo          paid tasks, from the site's own public receipts list (/api/receipts)
//   median-ms                             the middle payment time of people's paid tasks, from the same list
//   facts-date                            the day these were counted (UTC)
//
//   node readme-facts.mjs                    count everything and write it into README.md
//   node readme-facts.mjs --no-tests         only the live figures (the suites take a few minutes)
//   node readme-facts.mjs --check            count the tests and fail if README.md says something else
//   --site https://...                       where to read the live figures (default: ops/.env PUBLIC_SITE_URL)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { opsEnvFile, repoRoot } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const withTests = !args.includes('--no-tests');
const siteArg = args.includes('--site') ? args[args.indexOf('--site') + 1] : undefined;
const readmeFile = path.join(repoRoot, 'README.md');

/** Runs one folder's vitest suite and returns how many tests passed. Fails if any test failed. */
function passing(dir) {
  const report = path.join(os.tmpdir(), `blitz-vitest-${path.basename(dir)}-${process.pid}.json`);
  const r = spawnSync('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${report}`], {
    cwd: dir, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (!fs.existsSync(report)) throw new Error(`${path.basename(dir)}: vitest wrote no report (${(r.stderr ?? '').trim().split('\n').slice(-3).join(' ')})`);
  const j = JSON.parse(fs.readFileSync(report, 'utf8'));
  fs.rmSync(report, { force: true });
  if (j.numFailedTests > 0) throw new Error(`${path.basename(dir)}: ${j.numFailedTests} tests fail. Fix them first; the README only shows passing suites.`);
  return j.numPassedTests;
}

// Helpers and picture-takers in that folder, not tests.
const NOT_TESTS = ['pace.mjs', 'shots.mjs', 'readme-media.mjs'];
const facts = {};
if (withTests) {
  console.log('Running the engine and ai/ suites (a few minutes)');
  facts['tests-engine'] = passing(path.join(repoRoot, 'engine'));
  facts['tests-ai'] = passing(path.join(repoRoot, 'ai'));
  facts['tests-total'] = facts['tests-engine'] + facts['tests-ai'];
  facts.e2e = fs.readdirSync(path.join(repoRoot, 'app', 'tests', 'e2e')).filter((f) => f.endsWith('.mjs') && !NOT_TESTS.includes(f)).length;
}

if (!check) {
  const site = (siteArg || readEnv(opsEnvFile).PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const get = async (q) => {
    const res = await fetch(`${site}/api/receipts${q}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${site}/api/receipts${q}: HTTP ${res.status}`);
    return (await res.json()).totals;
  };
  const all = await get('');
  const people = await get('?people=1');
  facts.paid = all.paid.toLocaleString('en-US');
  facts['paid-people'] = all.byPeople.toLocaleString('en-US');
  facts['paid-demo'] = all.byDemo.toLocaleString('en-US');
  facts['median-ms'] = people.medianPayMs ?? 'none yet';
  facts['facts-date'] = new Date().toISOString().slice(0, 10);
}

let readme = fs.readFileSync(readmeFile, 'utf8');
const stale = [];
for (const [name, value] of Object.entries(facts)) {
  const re = new RegExp(`(<!--f:${name}-->)(.*?)(<!--/f-->)`, 'g');
  if (!re.test(readme)) continue;
  readme = readme.replace(re, (m, open, old, close) => {
    if (old !== String(value)) stale.push(`${name}: README says ${old}, counted ${value}`);
    return `${open}${value}${close}`;
  });
}
// The tests badge carries the total in its address, where a marker cannot go.
if (facts['tests-total'] !== undefined) {
  readme = readme.replace(/badge\/tests-(\d+)_passing/, (m, old) => {
    if (old !== String(facts['tests-total'])) stale.push(`tests badge: README says ${old}, counted ${facts['tests-total']}`);
    return `badge/tests-${facts['tests-total']}_passing`;
  });
}
if (check) {
  if (stale.length) {
    console.error(`README.md is out of date:\n  ${stale.join('\n  ')}\nRun: node ops/readme-facts.mjs`);
    process.exit(1);
  }
  console.log('README.md test figures are current');
} else {
  fs.writeFileSync(readmeFile, readme);
  console.log(stale.length ? `Updated:\n  ${stale.join('\n  ')}` : 'Nothing changed');
}
