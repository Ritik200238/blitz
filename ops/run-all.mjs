// Brings the whole product up, and does nothing for a part that already runs: safe to run again, and safe to run
// at every login or boot (see install-autostart.mjs).
//   1. the Fiber nodes, the safety watcher door and the keeper (start-nodes.mjs)
//   2. the engine (port 8460)
//   3. the website (port 3000; needs `npm run build` in app/ once)
//   4. the demo AI program (port 8450) and the demo worker (labelled robot)
// Each part writes its log and PID file in ops/nodes/ (run-<name>.log / run-<name>.pid).
//
//   node run-all.mjs             start what is not running
//   node run-all.mjs --no-demo   leave out the demo AI and the demo worker
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { nodesDir, opsDir, repoRoot } from './lib/paths.mjs';
import { ownedPid, portInUse, startDetached } from './lib/proc.mjs';
import { sleep } from './lib/rpc.mjs';

const withDemo = !process.argv.includes('--no-demo');
const node = process.execPath;
fs.mkdirSync(nodesDir, { recursive: true });
const say = (s) => console.log(s);

async function waitFor(url, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(3000) });
      return true;
    } catch { /* not yet */ }
  }
  return false;
}

/** Start one part unless its port already answers (or, with no port, unless our own process of it is alive). */
async function part({ name, dir, args, port, health, wait = 60 }) {
  const pidFile = path.join(nodesDir, `run-${name}.pid`);
  const running = port ? await portInUse(port) : ownedPid(pidFile) !== null;
  if (running) return say(`  ${name}: already running`);
  const pid = await startDetached({
    exe: node,
    args,
    cwd: path.join(repoRoot, dir),
    env: process.env,
    logFile: path.join(nodesDir, `run-${name}.log`),
    pidFile,
    what: name,
  });
  if (health && !(await waitFor(health, wait))) throw new Error(`${name} did not answer ${health} within ${wait} s. Look at ops/nodes/run-${name}.log`);
  say(`  ${name}: started (PID ${pid})${health ? `, answers ${health}` : ''}`);
}

say('1. Fiber nodes, safety watcher door, keeper');
const nodes = spawnSync(node, [path.join(opsDir, 'start-nodes.mjs')], { cwd: opsDir, stdio: 'inherit' });
if (nodes.status !== 0) throw new Error('start-nodes.mjs reported a problem (see above). Nothing else was started.');

say('2. Engine');
await part({ name: 'engine', dir: 'engine', args: ['--import', 'tsx', 'src/index.ts'], port: 8460, health: 'http://127.0.0.1:8460/api/health' });

say('3. Website');
if (!fs.existsSync(path.join(repoRoot, 'app', '.next', 'BUILD_ID'))) throw new Error('the website is not built. Run once: cd app && npm run build');
await part({ name: 'app', dir: 'app', args: ['node_modules/next/dist/bin/next', 'start', '-p', '3000'], port: 3000, health: 'http://localhost:3000/', wait: 90 });

say('4. Hosted MCP server (any AI client connects with our address and a key)');
await part({
  name: 'mcp-http',
  dir: 'ai',
  args: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/mcp/http.ts'],
  port: 8451,
  health: 'http://127.0.0.1:8451/health',
});

if (withDemo) {
  say('5. Demo AI and demo worker (labelled robot)');
  await part({
    name: 'ai',
    dir: 'ai',
    args: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/service/main.ts'],
    port: 8450,
    health: 'http://127.0.0.1:8450/status',
  });
  await part({ name: 'demo-worker', dir: 'ops', args: ['demo-worker.mjs'] });
}
say('All parts are up. Check any time: node status.mjs');
