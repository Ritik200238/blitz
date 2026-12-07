// Fails (exit 1) if a private key, password or token is in any file git would keep.
// It looks at every tracked file AND every new file that is not git-ignored (what `git add .`
// would take), so a secret is caught before the commit, not after.
// Uses read-only git commands only. Never prints a secret: findings show the file, the line and
// the rule, with the value masked.
//
// Three kinds of checks:
//   1. our real secrets (the values in ops/.env and engine/.env) must appear in no file at all
//   2. things shaped like secrets: key blocks, known token formats, `password = "<literal>"`
//   3. file names that must never be tracked (.env, *.key, *.pem, a node's key files)
// A line that must keep a harmless look-alike (a test fixture) can end with:  secret-scan: allow
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoRoot, opsEnvFile, engineEnvFile } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';

const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const files = [...new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean))];

const findings = [];
const mask = (s) => `${s.slice(0, 4)}...(${s.length} characters)`;
const add = (file, line, rule, sample) => findings.push({ file, line, rule, sample: sample ? mask(sample) : '' });

// 1. Our real secrets, exactly. Any env value whose name says it is secret counts.
// (The same value can sit in both env files; keep it once.)
const realByValue = new Map();
for (const envFile of [opsEnvFile, engineEnvFile]) {
  for (const [name, value] of Object.entries(readEnv(envFile))) {
    if (!/KEY|PASSWORD|SECRET|TOKEN/i.test(name) || /PUBKEY|PUBLIC/i.test(name) || value.length < 8) continue;
    // A key is just as dangerous without its 0x, so search for the bare hex (it matches both forms).
    realByValue.set(/^0x[0-9a-f]{64}$/i.test(value) ? value.slice(2) : value, name);
  }
}
const real = [...realByValue].map(([value, name]) => ({ name, value }));

// 2. Shapes.
const SHAPES = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI-style API key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Biscuit private key', /ed25519-private\/[0-9a-f]{64}/i],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
// `name = "literal"` where the name says secret and the literal looks random (not a placeholder).
const ASSIGNMENT = /(private[_-]?key|secret[_-]?key|secret|password|passwd|api[_-]?key|token|preimage|mnemonic)["']?\s*[:=]\s*["'`]?([A-Za-z0-9+/_\-]{16,})/gi;
function looksRandom(value) {
  if (/^(0x)?[0-9a-f]{32,}$/i.test(value)) return !/^(0x)?(.)\2+$/i.test(value); // long hex, but not 0000... / 1111...
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[+/_\-]/].filter((re) => re.test(value)).length;
  // A value that names itself ("test-admin-password-...", "0xvery-secret-key") is a test fixture or a
  // placeholder, not a random secret. Our real secrets are caught by check 1 whatever they look like.
  return kinds >= 3 && !/example|placeholder|replace|your[_-]|changeme|dummy|sample|xxxx|test|fake|mock|fixture|secret|password/i.test(value);
}

// 3. Names.
const FORBIDDEN_NAMES = [
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/, 'env file (only .env.example may be tracked)'],
  [/\.(key|pem|p12|pfx)$/i, 'key file'],
  [/(^|\/)ckb\/key$/, "a Fiber node's CKB key"],
  [/(^|\/)fiber\/sk$/, "a Fiber node's identity key"],
  [/\.sqlite(-\w+)?$/i, 'database file'],
];

for (const file of files) {
  for (const [re, why] of FORBIDDEN_NAMES) if (re.test(file)) add(file, 0, `file must not be tracked: ${why}`);

  const full = path.join(repoRoot, file);
  let buf;
  try {
    if (!fs.statSync(full).isFile()) continue;
    buf = fs.readFileSync(full);
  } catch {
    continue; // listed by git but gone from disk
  }
  // Real secrets are searched in every file, binary or not.
  for (const { name, value } of real) if (buf.includes(value)) add(file, 0, `contains the real value of ${name}`);

  if (buf.subarray(0, 8192).includes(0) || buf.length > 5 * 1024 * 1024) continue; // shapes: text files only
  const text = buf.toString('utf8');
  if (/^\s*(0x)?[0-9a-f]{64}\s*$/i.test(text)) add(file, 1, 'the whole file is one 64-hex value (looks like a raw key)');
  text.split('\n').forEach((line, i) => {
    if (line.includes('secret-scan: allow')) return;
    for (const [rule, re] of SHAPES) {
      const m = line.match(re);
      if (m) add(file, i + 1, rule, m[0]);
    }
    for (const m of line.matchAll(ASSIGNMENT)) {
      if (looksRandom(m[2])) add(file, i + 1, `${m[1]} set to a literal value`, m[2]);
    }
  });
}

console.log(`checked ${files.length} files (tracked + new, not ignored) against ${real.length} real secret value(s) and ${SHAPES.length + 1} shapes`);
if (!real.length) console.log('note: ops/.env and engine/.env hold no secrets yet, so only shapes and file names were checked');
if (findings.length) {
  for (const f of findings) console.log(`  FOUND  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.rule}  ${f.sample}`);
  console.log(`${findings.length} problem(s). Remove them (and change any secret that was already committed).`);
  process.exit(1);
}
console.log('no secrets found');
