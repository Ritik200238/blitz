// Stops the door and the nodes that start-nodes.mjs started. Nothing else is ever stopped:
// each PID file is checked against the live process (same program, same start time) first.
//
//   node stop-nodes.mjs             the door, all three nodes and the CKB RPC cache
//   node stop-nodes.mjs ai          only this node (the door keeps running)
//   node stop-nodes.mjs --keep-door all nodes, not the door
import fs from 'node:fs';
import path from 'node:path';
import { pidFile, doorPidFile, ckbCachePidFile, keeperPidFile, nodesDir, pickNodes, NODE_NAMES } from './lib/paths.mjs';
import { stopOwned } from './lib/proc.mjs';

const args = process.argv.slice(2);
const names = pickNodes(args);
const everything = names.length === NODE_NAMES.length;
const stopDoor = everything && !args.includes('--keep-door');

const report = (label, r) => console.log(`  ${label.padEnd(10)} ${r.stopped ? `stopped (PID ${r.pid}${r.forced ? ', had to force' : ''})` : r.reason}`);

// The keeper first, or it would start again what we stop. It is asked to stop (a file it looks for every
// second), then ended if it has not.
if (everything) {
  fs.writeFileSync(path.join(nodesDir, 'keep-nodes.stop'), '');
  report('keeper', await stopOwned(keeperPidFile, { graceMs: 3000 }));
}
if (stopDoor) report('watch-door', await stopOwned(doorPidFile, { graceMs: 5000 }));
// The demo, AI and watch nodes first, the hub last: the hub is what the others are connected to.
for (const name of ['demo', 'ai', 'watch', 'hub'].filter((n) => names.includes(n))) {
  report(name, await stopOwned(pidFile(name)));
}
// The nodes need the cache while they run, so it stops after them.
if (everything) report('ckb-cache', await stopOwned(ckbCachePidFile, { graceMs: 5000 }));
process.exit(0);
