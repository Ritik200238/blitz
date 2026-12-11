// Stops what run-all.mjs started (only those processes: a PID file plus the exact start time must match),
// then the Fiber nodes (stop-nodes.mjs, which stops the keeper first).
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { nodesDir, opsDir } from './lib/paths.mjs';
import { stopOwned } from './lib/proc.mjs';

for (const name of ['demo-worker', 'ai', 'mcp-http', 'app', 'engine']) {
  const r = await stopOwned(path.join(nodesDir, `run-${name}.pid`), { graceMs: 5_000 });
  console.log(`  ${name}: ${r.stopped ? 'stopped' : r.reason}`);
}
spawnSync(process.execPath, [path.join(opsDir, 'stop-nodes.mjs')], { cwd: opsDir, stdio: 'inherit' });
