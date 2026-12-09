// Keeps the Fiber nodes, the safety watcher door and the CKB RPC cache running: every 30 s it asks each one,
// and starts again whatever stopped (with start-nodes.mjs, which also reconnects the AI node to the hub).
// Why: on 2026-12-09 the PC ran short of memory, every node stopped, and the safety watcher was not running at
// the moment it had to collect a force-closed pay line's money (it did so once started again, 1.5 h late).
// A watcher that is down when a cheating close is published could lose money, so it must not stay down.
//
//   node keep-nodes.mjs          run in the foreground (start-nodes.mjs starts it in the background)
//
// A node that runs but has not answered for 3 minutes is stopped and started again. If starting fails, it waits
// 2 minutes before the next try. stop-nodes.mjs stops this keeper first, so stopped nodes stay stopped.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { NODE_NAMES, rpcUrl, pidFile, opsDir, DOOR_PORT, CKB_CACHE_PORT, nodesDir } from './lib/paths.mjs';
import { answers, sleep } from './lib/rpc.mjs';
import { portInUse, stopOwned } from './lib/proc.mjs';

const EVERY_MS = 30_000;
const HUNG_AFTER_MS = 3 * 60_000;
const AFTER_FAILED_START_MS = 2 * 60_000;
const stopFile = path.join(nodesDir, 'keep-nodes.stop');

const log = (text) => console.log(`${new Date().toISOString()} ${text}`);
const silentSince = new Map(); // node -> when it last stopped answering
let nextStartAt = 0;

function runStartNodes() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(opsDir, 'start-nodes.mjs'), '--no-keep'], { cwd: opsDir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, tail: out.trim().split(/\r?\n/).slice(-3).join(' | ') }));
  });
}

fs.rmSync(stopFile, { force: true });
log('keeper started');
while (!fs.existsSync(stopFile)) {
  const down = [];
  for (const name of NODE_NAMES) {
    if (await answers(rpcUrl(name))) {
      silentSince.delete(name);
      continue;
    }
    if (!silentSince.has(name)) silentSince.set(name, Date.now());
    down.push(name);
  }
  const doorUp = await portInUse(DOOR_PORT);
  const cacheUp = await portInUse(CKB_CACHE_PORT);
  if (!doorUp) down.push('watch-door');
  if (!cacheUp) down.push('ckb-cache');

  if (down.length && Date.now() >= nextStartAt) {
    // A node that still runs but stays silent is stuck: stop it, so start-nodes.mjs starts a fresh one.
    for (const name of NODE_NAMES) {
      if (Date.now() - (silentSince.get(name) ?? Date.now()) >= HUNG_AFTER_MS) {
        const r = await stopOwned(pidFile(name));
        if (r.stopped) log(`${name} did not answer for 3 minutes: stopped it`);
      }
    }
    log(`not answering: ${down.join(', ')}. Starting again.`);
    const r = await runStartNodes();
    if (r.code === 0) {
      log(`started again: ${r.tail}`);
      silentSince.clear();
    } else {
      log(`start failed (exit ${r.code}): ${r.tail}`);
      nextStartAt = Date.now() + AFTER_FAILED_START_MS;
    }
  }
  for (let waited = 0; waited < EVERY_MS && !fs.existsSync(stopFile); waited += 1000) await sleep(1000);
}
fs.rmSync(stopFile, { force: true });
log('keeper stopped (asked to)');
process.exit(0);
