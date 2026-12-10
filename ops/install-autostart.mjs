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

if (process.argv.includes('--status')) {
  const r = schtasks('/Query', '/TN', TASK);
  console.log(r.status === 0 ? `"${TASK}" is installed.` : `"${TASK}" is not installed.`);
  process.exit(r.status === 0 ? 0 : 1);
}
if (process.argv.includes('--remove')) {
  const r = schtasks('/Delete', '/TN', TASK, '/F');
  console.log(r.status === 0 ? 'Removed.' : `Nothing to remove (${(r.stderr || r.stdout).trim()})`);
  process.exit(0);
}
// The task runs a small command that moves to ops/ first (the scripts find their files from there).
const run = `cmd /c cd /d "${opsDir}" && "${process.execPath}" run-all.mjs >> "${path.join(opsDir, 'nodes', 'autostart.log')}" 2>&1`;
const r = schtasks('/Create', '/TN', TASK, '/TR', run, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F');
if (r.status !== 0) {
  console.log(`Could not add the task: ${(r.stderr || r.stdout).trim()}`);
  process.exit(1);
}
console.log(`Added "${TASK}": at every login it runs run-all.mjs (log: ops/nodes/autostart.log).`);
console.log('Check:  node install-autostart.mjs --status     Remove:  node install-autostart.mjs --remove');
