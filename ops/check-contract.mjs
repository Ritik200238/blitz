// The screens and the engine share one contract file. Fails if the two copies differ.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const norm = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
if (norm('engine/src/contract.ts') !== norm('app/src/lib/contract.ts')) {
  console.error('contract.ts differs between engine/src and app/src/lib. Copy engine/src/contract.ts over the app copy.');
  process.exit(1);
}
console.log('contract copies match');

// The ops scripts keep their own copy of each token's script and cell dep (lib/coins.mjs, plain JS):
// every one of those hex strings must appear in contract.ts too.
const { COINS: OPS_COINS } = await import('./lib/coins.mjs');
const contract = norm('engine/src/contract.ts').toLowerCase();
const missing = [];
for (const c of Object.values(OPS_COINS)) {
  const hexes = JSON.stringify([c.udt, c.cellDep]).match(/0x[0-9a-f]+/gi) ?? [];
  for (const h of hexes) if (!contract.includes(h.toLowerCase())) missing.push(`${c.id}: ${h}`);
}
if (missing.length) {
  console.error(`ops/lib/coins.mjs has values that contract.ts does not:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}
console.log('ops coin list matches contract.ts');
