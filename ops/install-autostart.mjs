// Windows: makes run-all.mjs start by itself every time you log in to this computer, so a restart does not
// silently take the product down. (On a Linux server use ops/deploy/systemd instead.)
//
//   node install-autostart.mjs            add the task "Blitz start everything" (runs at your login)
//   node install-autostart.mjs --remove   take it away
//   node install-autostart.mjs --status   say whether it is there
// It runs as you, never as an administrator, and starts nothing now: run `node run-all.mjs` for that.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { opsDir } from './lib/paths.mjs';

const TASK = 'Blitz start everything';
if (process.platform !== 'win32') {
  console.log('This is for Windows. On Linux use ops/deploy/systemd (see ops/deploy/README.md, step 8).');
  process.exit(2);
}
const schtasks = (...args) => spawnSync('schtasks', args, { encoding: 'utf8' });
// Without administrator rights Windows refuses a login task. The same thing, for this user only, is an entry in
// the per-user startup list (no admin needed).
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const reg = (...args) => spawnSync('reg', args, { encoding: 'utf8' });
const inRunKey = () => reg('query', RUN_KEY, '/v', TASK).status === 0;

if (process.argv.includes('--status')) {
  const r = schtasks('/Query', '/TN', TASK);
  const there = r.status === 0 || inRunKey();
  console.log(there ? `"${TASK}" is installed${r.status === 0 ? '' : ' (in the per-user startup list)'}.` : `"${TASK}" is not installed.`);
  process.exit(there ? 0 : 1);
}
if (process.argv.includes('--remove')) {
  const r = schtasks('/Delete', '/TN', TASK, '/F');
  const k = inRunKey() ? reg('delete', RUN_KEY, '/v', TASK, '/f') : null;
  console.log(r.status === 0 || k?.status === 0 ? 'Removed.' : `Nothing to remove (${(r.stderr || r.stdout).trim()})`);
  process.exit(0);
}
// The entry starts autostart.mjs with no window: a visible window that someone closes takes the half-done start
// down with it (seen 11 Dec 2026: the log stopped at "1. Start nodes" with no error and nothing was running).
const run = `powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -WorkingDirectory '${opsDir}' -FilePath '${process.execPath}' -ArgumentList 'autostart.mjs'"`;
const r = schtasks('/Create', '/TN', TASK, '/TR', run, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F');
if (r.status !== 0) {
  console.log(`Could not add a scheduled task (${(r.stderr || r.stdout).trim()}). Using the per-user startup list instead.`);
  const k = reg('add', RUN_KEY, '/v', TASK, '/t', 'REG_SZ', '/d', run, '/f');
  if (k.status !== 0) {
    console.log(`Could not add that either: ${(k.stderr || k.stdout).trim()}`);
    process.exit(1);
  }
}
console.log(`Added "${TASK}": at every login it runs run-all.mjs (log: ops/nodes/autostart.log).`);
console.log('Check:  node install-autostart.mjs --status     Remove:  node install-autostart.mjs --remove');
