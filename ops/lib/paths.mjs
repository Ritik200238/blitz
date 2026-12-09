// One place for every path and port the ops scripts use, so the scripts cannot drift apart.
// Ports are fixed by docs/ARCHITECTURE.md.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const opsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = path.resolve(opsDir, '..');

// BLITZ_OPS_HOME moves everything that is generated (nodes, program, .env) to another folder.
// Only used to try the setup in a throwaway folder; normal runs leave it unset.
const home = process.env.BLITZ_OPS_HOME ? path.resolve(process.env.BLITZ_OPS_HOME) : opsDir;

// Git-ignored: node data, keys, logs, PID files, faucet markers, state.json.
export const nodesDir = path.join(home, 'nodes');
// Git-ignored: the fnn program.
export const binDir = path.join(home, 'bin');
// Git-ignored: FIBER_SECRET_KEY_PASSWORD and FUNDING_PRIVATE_KEY.
export const opsEnvFile = path.join(home, '.env');
// Git-ignored: what the engine reads. (A throwaway BLITZ_OPS_HOME gets its own copy, so a
// trial run can never overwrite the real engine/.env.)
export const engineEnvFile = process.env.BLITZ_OPS_HOME ? path.join(home, 'engine.env') : path.join(repoRoot, 'engine', '.env');
// Non-secret facts for the other builders.
export const stateFile = path.join(nodesDir, 'state.json');
export const faucetDir = path.join(nodesDir, 'faucet');
export const configTemplate = path.join(opsDir, 'config', 'testnet-v0.10.1.yml');

export const FNN_VERSION = 'v0.10.1';
export const fnnExe = path.join(binDir, process.platform === 'win32' ? 'fnn.exe' : 'fnn');

// All RPC ports listen on 127.0.0.1 only: a Fiber RPC port can move money and has no password by default.
export const NODES = {
  hub: { rpcPort: 8427, p2pPort: 8428, role: 'our server: has a pay line with every worker and every AI' },
  watch: { rpcPort: 8437, p2pPort: 8438, role: 'safety watcher (watchtower), kept separate from the hub on purpose' },
  ai: { rpcPort: 8447, p2pPort: 8448, role: "the demo AI's own wallet" },
  demo: { rpcPort: 8487, p2pPort: 8488, role: 'the demo worker wallet: answers AI questions when no person is online, labelled demo' },
};
export const NODE_NAMES = Object.keys(NODES);
export const DOOR_PORT = 8439;

export const CKB_RPC_URL = process.env.CKB_RPC_URL || 'https://testnet.ckbapp.dev/';
// Both public testnet endpoints listed in the Nervos docs (docs.nervos.org, "Public RPC Nodes").
export const CKB_UPSTREAMS = [CKB_RPC_URL, ...['https://testnet.ckbapp.dev/', 'https://testnet.ckb.dev/'].filter((u) => u !== CKB_RPC_URL)];
// Our nodes talk to the CKB chain through ckb-rpc-cache.mjs (see the reason in that file).
export const CKB_CACHE_PORT = 8409;
export const CKB_CACHE_URL = `http://127.0.0.1:${CKB_CACHE_PORT}/`;
export const ckbCachePidFile = path.join(nodesDir, 'ckb-rpc-cache.pid');
export const ckbCacheLogFile = path.join(nodesDir, 'ckb-rpc-cache.log');

export const nodeDir = (name) => path.join(nodesDir, name);
export const rpcUrl = (name) => `http://127.0.0.1:${NODES[name].rpcPort}`;
export const pidFile = (name) => path.join(nodeDir(name), 'fnn.pid');
export const logFile = (name) => path.join(nodeDir(name), 'node.log');
export const doorPidFile = path.join(nodesDir, 'watch-door.pid');
export const doorLogFile = path.join(nodesDir, 'watch-door.log');
export const keeperPidFile = path.join(nodesDir, 'keep-nodes.pid');
export const keeperLogFile = path.join(nodesDir, 'keep-nodes.log');
export const doorUrl = `ws://127.0.0.1:${DOOR_PORT}`;

/** Node names from the command line (e.g. `node start-nodes.mjs hub ai`), or all three. */
export function pickNodes(argv) {
  const asked = argv.filter((a) => !a.startsWith('-'));
  const unknown = asked.filter((a) => !NODES[a]);
  if (unknown.length) throw new Error(`unknown node name: ${unknown.join(', ')} (use: ${NODE_NAMES.join(', ')})`);
  return asked.length ? asked : NODE_NAMES;
}
