// Run at login by the entry install-autostart.mjs adds. Starts everything with run-all.mjs, with no window on
// screen (a visible window that gets closed takes the half-done start down with it), a time on every line of
// ops/nodes/autostart.log, and up to three tries: right after login the PC is busy and a first try can fail.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const opsDir = path.dirname(fileURLToPath(import.meta.url));
const logFile = path.join(opsDir, 'nodes', 'autostart.log');
const TRIES = 3;
const WAIT_MS = 60_000;

fs.mkdirSync(path.dirname(logFile), { recursive: true });
const log = fs.openSync(logFile, 'a');
const say = (text) => fs.writeSync(log, `${new Date().toISOString()} ${text}\n`);

let ok = false;
for (let i = 1; i <= TRIES && !ok; i++) {
  say(`autostart: try ${i} of ${TRIES}`);
  const r = spawnSync(process.execPath, [path.join(opsDir, 'run-all.mjs')], { cwd: opsDir, stdio: ['ignore', log, log], windowsHide: true });
  ok = r.status === 0;
  say(`autostart: try ${i} ${ok ? 'worked, all parts are up' : `failed (${r.error?.message ?? `exit ${r.status}${r.signal ? `, ${r.signal}` : ''}`})`}`);
  if (!ok && i < TRIES) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
}
// When the screens are hosted on Vercel (public-tunnels.mjs has run once, so ops/.env names the site), open the
// tunnels again too: their addresses changed with the restart, and the hosted site must be pointed at the new ones.
const opsEnv = path.join(opsDir, '.env');
const hosted = ok && fs.existsSync(opsEnv) && /^PUBLIC_SITE_URL=\S/m.test(fs.readFileSync(opsEnv, 'utf8'));
let tunnelsOk = !hosted;
for (let i = 1; hosted && i <= TRIES; i++) {
  say(`autostart: public tunnels, try ${i} of ${TRIES}`);
  const r = spawnSync(process.execPath, [path.join(opsDir, 'public-tunnels.mjs')], { cwd: opsDir, stdio: ['ignore', log, log], windowsHide: true });
  say(`autostart: public tunnels ${r.status === 0 ? 'open, hosted site pointed at them' : `failed (exit ${r.status})`}`);
  tunnelsOk = r.status === 0;
  if (tunnelsOk) break;
  if (i < TRIES) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
}
ok = ok && tunnelsOk;
fs.closeSync(log);
process.exit(ok ? 0 : 1);
