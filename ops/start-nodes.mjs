// Starts the three Fiber nodes and the safety watcher door in the background, then proves they work:
//   1. each node answers node_info
//   2. engine/.env and ops/nodes/state.json are written (other parts are waiting for them)
//   3. the AI node is reconnected to the hub and both sides list each other
// Step 3 matters: after a restart a node cannot pay until it is reconnected, and a wrong
// address gives no error, so we check the peer lists instead of trusting the call.
//
//   node start-nodes.mjs            start everything that is not running yet
//   node start-nodes.mjs hub ai     only these nodes
//   node start-nodes.mjs --no-door  do not start the door
//   node start-nodes.mjs --no-keep  do not start the keeper (keep-nodes.mjs, restarts whatever stops)
import fs from 'node:fs';
import path from 'node:path';
import { NODE_NAMES, NODES, nodeDir, rpcUrl, pidFile, logFile, fnnExe, opsEnvFile, opsDir, pickNodes, DOOR_PORT, doorPidFile, doorLogFile, keeperPidFile, keeperLogFile, nodesDir, CKB_CACHE_PORT, ckbCachePidFile, ckbCacheLogFile } from './lib/paths.mjs';
import { readEnv } from './lib/env.mjs';
import { fiber, sleep, answers, connectAndVerify, channelsWith, isReady, strip0x, peerIdFromPubkey } from './lib/rpc.mjs';
import { ownedPid, startDetached, portInUse } from './lib/proc.mjs';
import { writeEnvAndState } from './write-env.mjs';
import { payCoin, channelInCoin } from './lib/coins.mjs';

const names = pickNodes(process.argv.slice(2));
const withDoor = !process.argv.includes('--no-door');
const withKeeper = !process.argv.includes('--no-keep') && names.length === NODE_NAMES.length;
const password = readEnv(opsEnvFile).FIBER_SECRET_KEY_PASSWORD;
if (!password || !fs.existsSync(fnnExe)) throw new Error('not set up yet. Run: node setup-nodes.mjs');

let failed = false;
const problem = (text) => { failed = true; console.log(`  PROBLEM: ${text}`); };

console.log('0. Local CKB RPC cache (serves the genesis block the nodes need when funding a pay line)');
if (ownedPid(ckbCachePidFile)) console.log(`  already running (PID ${ownedPid(ckbCachePidFile)})`);
else if (await portInUse(CKB_CACHE_PORT)) throw new Error(`port ${CKB_CACHE_PORT} is used by another program that these scripts did not start. Stop it first.`);
else {
  const env = { ...process.env }; delete env.FIBER_SECRET_KEY_PASSWORD;
  const pid = await startDetached({ exe: process.execPath, args: [path.join(opsDir, 'ckb-rpc-cache.mjs')], cwd: opsDir, env, logFile: ckbCacheLogFile, pidFile: ckbCachePidFile, what: 'ckb-rpc-cache' });
  console.log(`  started (PID ${pid}) on 127.0.0.1:${CKB_CACHE_PORT}, log: ${ckbCacheLogFile}`);
}

console.log('1. Start nodes');
for (const name of names) {
  const { rpcPort, p2pPort } = NODES[name];
  const running = ownedPid(pidFile(name));
  if (running) { console.log(`  ${name.padEnd(5)} already running (PID ${running})`); continue; }
  if (!fs.existsSync(path.join(nodeDir(name), 'config.yml'))) throw new Error(`${name}: no config.yml. Run: node setup-nodes.mjs`);
  // A busy port means a program we did not start. We never stop those; the user has to.
  for (const port of [rpcPort, p2pPort]) {
    if (await portInUse(port)) throw new Error(`${name}: port ${port} is already used by another program that these scripts did not start. Stop it first.`);
  }
  const pid = await startDetached({
    exe: fnnExe,
    args: ['-c', 'config.yml', '-d', '.'], // the documented start command, run inside the node's folder
    cwd: nodeDir(name),
    // The password reaches fnn through its environment only. It is not on the command line (other
    // users could read that) and not in any log.
    env: { ...process.env, FIBER_SECRET_KEY_PASSWORD: password, RUST_LOG: 'info' },
    logFile: logFile(name),
    pidFile: pidFile(name),
    what: `fnn ${name}`,
  });
  console.log(`  ${name.padEnd(5)} started (PID ${pid}), log: ${logFile(name)}`);
}

console.log('2. Wait until each node answers');
const info = {};
for (const name of names) {
  const t0 = Date.now();
  while (!(await answers(rpcUrl(name)))) {
    if (!ownedPid(pidFile(name))) throw new Error(`${name} stopped while starting. Look at the end of ${logFile(name)}`);
    if (Date.now() - t0 > 120_000) throw new Error(`${name} did not answer node_info within 120 s. Look at ${logFile(name)}`);
    await sleep(1000);
  }
  info[name] = await fiber(rpcUrl(name), 'node_info');
  console.log(`  ${name.padEnd(5)} answers after ${((Date.now() - t0) / 1000).toFixed(1)} s  version ${info[name].version}  pubkey ${strip0x(info[name].pubkey)}`);
}

if (withDoor) {
  console.log('3. Safety watcher door');
  const running = ownedPid(doorPidFile);
  if (running) {
    console.log(`  already running (PID ${running})`);
  } else if (await portInUse(DOOR_PORT)) {
    problem(`port ${DOOR_PORT} is used by another program that these scripts did not start; the door was not started`);
  } else {
    // The door needs no secrets, so it gets none: drop the node password from its environment.
    const { FIBER_SECRET_KEY_PASSWORD: _drop, ...env } = process.env;
    const pid = await startDetached({ exe: process.execPath, args: [path.join(opsDir, 'watch-door.mjs')], cwd: opsDir, env, logFile: doorLogFile, pidFile: doorPidFile, what: 'watch-door' });
    for (let i = 0; i < 40 && !(await portInUse(DOOR_PORT)); i++) await sleep(250);
    if (await portInUse(DOOR_PORT)) console.log(`  started (PID ${pid}) on 127.0.0.1:${DOOR_PORT}, log: ${doorLogFile}`);
    else problem(`the door did not start listening. Look at ${doorLogFile}`);
  }
}

console.log('4. Files for the other parts');
try {
  await writeEnvAndState({ log: (line) => console.log(`  ${line}`) });
} catch (e) {
  problem(`could not write engine/.env and state.json: ${e.message}`);
}

console.log('5. Reconnect the AI node to the hub');
if (!(await answers(rpcUrl('hub'))) || !(await answers(rpcUrl('ai')))) {
  console.log('  skipped: the hub and the AI node are not both running');
} else {
  const hub = info.hub ?? await fiber(rpcUrl('hub'), 'node_info');
  const ai = info.ai ?? await fiber(rpcUrl('ai'), 'node_info');
  const link = await connectAndVerify({
    fromUrl: rpcUrl('ai'), toUrl: rpcUrl('hub'), fromPubkey: ai.pubkey, toPubkey: hub.pubkey,
    toAddress: `/ip4/127.0.0.1/tcp/${NODES.hub.p2pPort}/p2p/${peerIdFromPubkey(hub.pubkey)}`,
  });
  if (!link.ok) {
    problem(`the AI node and the hub do not list each other as peers after ${Math.round(link.ms / 1000)} s. ${link.lastError}`);
  } else {
    console.log(`  connected: each side lists the other (${(link.ms / 1000).toFixed(1)} s, ${link.attempts} connect call(s))`);
    // If the pay line exists it must be usable again on both sides before anyone pays.
    // Only a line in the pay coin (PAY_COIN) counts: the AI pays in that coin.
    const coin = payCoin();
    const inCoin = (list) => list.filter((c) => channelInCoin(c, coin));
    const aiSide = inCoin(await channelsWith(rpcUrl('ai'), hub.pubkey));
    if (!aiSide.length) {
      console.log(`  no AI -> hub pay line in ${coin.symbol} yet. Run: node fund.mjs, then node open-ai-channel.mjs`);
    } else {
      const t0 = Date.now();
      let ok = false;
      while (Date.now() - t0 < 60_000 && !ok) {
        ok = inCoin(await channelsWith(rpcUrl('ai'), hub.pubkey)).some(isReady) && inCoin(await channelsWith(rpcUrl('hub'), ai.pubkey)).some(isReady);
        if (!ok) await sleep(1000);
      }
      if (ok) console.log(`  AI -> hub pay line in ${coin.symbol} is ready on both sides`);
      else problem(`the AI -> hub pay line in ${coin.symbol} is not ready on both sides yet. Check: node status.mjs`);
    }
  }
}

if (withKeeper) {
  console.log('6. Keeper (starts again whatever stops)');
  if (ownedPid(keeperPidFile)) console.log(`  already running (PID ${ownedPid(keeperPidFile)})`);
  else {
    const { FIBER_SECRET_KEY_PASSWORD: _drop, ...env } = process.env;
    const pid = await startDetached({ exe: process.execPath, args: [path.join(opsDir, 'keep-nodes.mjs')], cwd: opsDir, env, logFile: keeperLogFile, pidFile: keeperPidFile, what: 'keep-nodes' });
    console.log(`  started (PID ${pid}), log: ${keeperLogFile}`);
  }
}

console.log(failed ? 'Started, but with problems (see above).' : `All good. PID files are in ${nodesDir}. Check any time: node status.mjs`);
process.exit(failed ? 1 : 0);
