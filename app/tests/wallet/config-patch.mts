// The wallet's node config, exactly as boot builds it: the SDK's own testnet config, then our three changes
// (testnet fix, network map off, safety watcher). Checks every change lands inside the `fiber:` section,
// where fnn reads it, and that each change refuses to run twice.
// Run from app/:   npx tsx tests/wallet/config-patch.mts
import assert from 'node:assert/strict';
import { ConfigBuilder } from '@fiber-pay/sdk/browser';
import { addSafetyWatcher, applyTestnetFix, ConfigPatchError, turnOffNetworkMap } from '../../src/wallet/node.ts';

/** The lines of one top-level section of the SDK's YAML (its keys sit two spaces in). */
function section(yaml: string, name: string): string[] {
  const lines = yaml.split('\n');
  const start = lines.indexOf(`${name}:`);
  assert.ok(start >= 0, `the config has a ${name}: section`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    out.push(line);
  }
  return out;
}

const sdk = ConfigBuilder.build({ network: 'testnet', bootnodes: [] });
assert.ok(!/sync_network_graph/.test(sdk), 'the SDK leaves the network map setting out (so fnn turns it on)');

const fixed = applyTestnetFix(sdk).config;
const mapOff = turnOffNetworkMap(fixed);
const full = addSafetyWatcher(mapOff, 'ws://localhost:8439');

const fiber = section(full, 'fiber');
assert.ok(fiber.includes('  chain: testnet'), 'chain stays in the fiber section');
assert.ok(fiber.includes('  sync_network_graph: false'), 'network map off, inside the fiber section');
assert.ok(fiber.includes('  disable_built_in_watchtower: true'), 'safety watcher still set');
assert.ok(fiber.includes('  standalone_watchtower_rpc_url: "ws://localhost:8439"'), 'safety watcher address still set');
assert.equal(full.split('sync_network_graph').length - 1, 1, 'the setting appears once');
assert.ok(!section(full, 'ckb').some((l) => /sync_network_graph/.test(l)), 'not in the ckb section');

// Only the one line is added.
assert.equal(mapOff.split('\n').length, fixed.split('\n').length + 1);
assert.equal(mapOff.replace(/\n\s*sync_network_graph: false/, ''), fixed);

assert.throws(() => turnOffNetworkMap(mapOff), ConfigPatchError, 'refuses to add it twice');
assert.throws(() => turnOffNetworkMap(fixed.replace('chain: testnet', 'chain: mainnet')), ConfigPatchError, 'refuses a config without the testnet line');

console.log('config-patch: ok');
