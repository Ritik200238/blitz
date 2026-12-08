// Prints the safety watcher's wallet address, to send it practice coins on its own server. It only pays
// transaction fees, and only when it has to step in for a worker.
//   node guard-address.mjs
import { rpcUrl } from './lib/paths.mjs';
import { fiber } from './lib/rpc.mjs';
import { addressOfLock } from './lib/wallet.mjs';

const info = await fiber(rpcUrl('watch'), 'node_info');
console.log(addressOfLock(info.default_funding_lock_script));
