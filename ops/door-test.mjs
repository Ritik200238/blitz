// Proves the safety watcher door does its one job, over WebSocket and over HTTP POST:
//   - a watchtower call is passed on to the watch node (we see the node's own answer)
//   - everything else is refused by the door and never reaches the node
// The calls used are harmless: removing a preimage that was never stored, and a watchtower call
// with empty parameters that the node itself rejects.
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { DOOR_PORT, rpcUrl } from './lib/paths.mjs';
import { WATCHTOWER_METHODS } from './lib/watchtower-methods.mjs';

const HTTP = `http://127.0.0.1:${DOOR_PORT}`;
const WS = `ws://127.0.0.1:${DOOR_PORT}`;
// Methods that move money or reveal state. None may pass.
const MUST_BE_REFUSED = ['node_info', 'list_channels', 'list_peers', 'open_channel', 'accept_channel', 'shutdown_channel',
  'send_payment', 'new_invoice', 'get_payment', 'connect_peer', 'disconnect_peer', 'graph_nodes', 'backup', 'made_up_method'];

let failed = 0;
const check = (ok, text) => { if (!ok) failed += 1; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`); };
const call = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params: [params] });
const isDoorRefusal = (a) => a?.error?.code === -32601 && /door/.test(a.error.message);

async function overHttp(message) {
  const res = await fetch(HTTP, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
  return res.json();
}
function overWs(message) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(WS);
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('no answer over WebSocket within 10 s')); }, 10_000);
    socket.on('open', () => socket.send(JSON.stringify(message)));
    socket.on('message', (data) => { clearTimeout(timer); socket.close(); resolve(JSON.parse(data.toString())); });
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// What the watch node itself answers when asked directly; the door must hand back the same.
const harmless = () => call('remove_preimage', { payment_hash: '0x' + crypto.randomBytes(32).toString('hex') });
const direct = await (await fetch(rpcUrl('watch'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(harmless()) })).json();
console.log(`watch node asked directly, remove_preimage (unknown hash) answers: ${JSON.stringify(direct).slice(0, 160)}`);

for (const [name, send] of [['WebSocket', overWs], ['HTTP POST', overHttp]]) {
  console.log(`${name}`);
  const passed = await send(harmless());
  check(!passed.error && JSON.stringify(passed.result) === JSON.stringify(direct.result), `watchtower call remove_preimage is passed on (answer: ${JSON.stringify(passed).slice(0, 120)})`);

  // Empty parameters: the door lets the method through, the NODE rejects the parameters.
  const fromNode = await send(call('create_watch_channel', {}));
  check(Boolean(fromNode.error) && !isDoorRefusal(fromNode), `watchtower call create_watch_channel reaches the node (node's own error code ${fromNode.error?.code})`);

  for (const method of MUST_BE_REFUSED) {
    const answer = await send(call(method, {}));
    check(isDoorRefusal(answer), `${method} is refused by the door`);
  }

  const batch = await send([harmless(), call('node_info', {}, 2)]);
  check(Array.isArray(batch) && batch.length === 2 && batch.every(isDoorRefusal), 'a batch that hides node_info behind a watchtower call is refused as a whole');

  const everyAllowed = await send([...WATCHTOWER_METHODS].map((m, i) => call(m, {}, i + 1)));
  check(Array.isArray(everyAllowed) && everyAllowed.length === WATCHTOWER_METHODS.size && !everyAllowed.some(isDoorRefusal), `all ${WATCHTOWER_METHODS.size} watchtower methods get past the door`);
}

console.log('Not JSON');
const junk = await (await fetch(HTTP, { method: 'POST', body: 'hello' })).json();
check(junk.error?.code === -32700, 'text that is not JSON gets a parse error, nothing is forwarded');

console.log(failed ? `${failed} check(s) FAILED` : 'All door checks passed.');
process.exit(failed ? 1 : 0);
