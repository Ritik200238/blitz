// The screens keep their own copy of the admin / Inside view API shapes (they cannot import from the engine).
// The two files must stay byte-identical, like contract.ts.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('judge-api.ts', () => {
  const engineCopy = path.resolve(process.cwd(), 'src', 'judge', 'judge-api.ts');
  const appCopy = path.resolve(process.cwd(), '..', 'app', 'src', 'app', 'inside', 'judge-api.ts');

  it('is the same file in the engine and in the app', () => {
    const normalise = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    expect(normalise(appCopy)).toBe(normalise(engineCopy));
  });

  it('has no imports, so both sides can use it', () => {
    expect(fs.readFileSync(engineCopy, 'utf8')).not.toMatch(/^\s*import\s/m);
  });
});
