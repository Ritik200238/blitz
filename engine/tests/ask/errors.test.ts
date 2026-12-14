// Every refusal tells an AI what went wrong, whether trying again can work, and (for the ones an AI meets) what to do next.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.ts';
import { ERROR_FIX, retryHintFor } from '../../src/contract.ts';
import { resetDbForTests } from '../../src/db.ts';

const app = buildApp();
beforeEach(() => {
  resetDbForTests();
});

describe('error replies', () => {
  it('a missing key: what to do next, and fix it before trying again', async () => {
    const res = await app.request('/api/ask', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'no_api_key', message: 'Send your API key as a Bearer token.', retry: 'after_fix', fix: ERROR_FIX.no_api_key });
  });

  it('an unknown address: sending it again cannot work', async () => {
    const res = await app.request('/api/no-such-thing');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'not_found', retry: 'no' });
  });

  it('retry follows the status: busy or limited is later, a bad request is after a fix, a conflict is no', () => {
    expect([429, 500, 503].map(retryHintFor)).toEqual(['later', 'later', 'later']);
    expect([400, 401, 402, 422].map(retryHintFor)).toEqual(['after_fix', 'after_fix', 'after_fix', 'after_fix']);
    expect([403, 404, 409, 410, 413].map(retryHintFor)).toEqual(['no', 'no', 'no', 'no', 'no']);
  });
});
