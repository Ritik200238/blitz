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
