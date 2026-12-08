// node --test lib/hedge.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { forward, onlyReads } from './hedge.mjs';

const reply = (text, status = 200) => ({ status, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
/** A fake fetch: each endpoint answers after `ms`, fails, or returns a status. Records who was asked. */
const fake = (plan, asked) => (url) => {
  asked.push(url);
  const p = plan[url];
  return new Promise((resolve, reject) => setTimeout(() => (p.fail ? reject(new Error('down')) : resolve(reply(url, p.status))), p.ms ?? 0));
};
const run = async (plan, hedge) => {
  const asked = [];
  const res = await forward(['a', 'b'], '{}', { hedge, hedgeMs: 20, fetchImpl: fake(plan, asked) });
  return { from: res.body.toString(), asked };
};

test('a quick first endpoint is the only one asked', async () => {
  assert.deepEqual(await run({ a: { ms: 1 }, b: { ms: 1 } }, true), { from: 'a', asked: ['a'] });
});
test('a slow first endpoint: the second is asked too and wins', async () => {
  assert.deepEqual(await run({ a: { ms: 200 }, b: { ms: 1 } }, true), { from: 'b', asked: ['a', 'b'] });
});
test('a slow first endpoint can still win after the second was asked', async () => {
  assert.equal((await run({ a: { ms: 40 }, b: { ms: 200 } }, true)).from, 'a');
});
test('a write waits for the first endpoint however slow it is', async () => {
  assert.deepEqual(await run({ a: { ms: 60 }, b: { ms: 1 } }, false), { from: 'a', asked: ['a'] });
});
test('a down or overloaded endpoint falls through, for reads and writes', async () => {
  assert.equal((await run({ a: { fail: true }, b: {} }, false)).from, 'b');
  assert.equal((await run({ a: { status: 429 }, b: {} }, true)).from, 'b');
});
test('all down: the error comes back', async () => {
  await assert.rejects(run({ a: { fail: true }, b: { fail: true } }, true), /down/);
});
test('what counts as reading', () => {
  assert.equal(onlyReads({ method: 'get_cells' }), true);
  assert.equal(onlyReads([{ method: 'get_cells' }, { method: 'get_tip_header' }]), true);
  assert.equal(onlyReads({ method: 'send_transaction' }), false);
  assert.equal(onlyReads([{ method: 'get_cells' }, { method: 'send_transaction' }]), false);
  assert.equal(onlyReads(undefined), false);
  assert.equal(onlyReads([]), false);
});
