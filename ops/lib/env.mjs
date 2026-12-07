// Small reader/writer for KEY=VALUE files (ops/.env and engine/.env).
// Values are never printed by anything in this file.
import fs from 'node:fs';
import path from 'node:path';

/** Read KEY=VALUE lines into an object. Missing file = empty object. */
export function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/**
 * Set keys in an env file and keep every other line (comments, order) as it was.
 * Written through a temp file + rename so a crash cannot leave half a file behind:
 * these files hold the only copy of the node password and the funding key.
 */
export function upsertEnv(file, values) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const left = { ...values };
  const next = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=/);
    if (m && m[1] in left) {
      const v = left[m[1]];
      delete left[m[1]];
      return `${m[1]}=${v}`;
    }
    return line;
  });
  for (const [k, v] of Object.entries(left)) next.push(`${k}=${v}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, next.join('\n') + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Write a JSON file through a temp file + rename (readers never see half a file). */
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
