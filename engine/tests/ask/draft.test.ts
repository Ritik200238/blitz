// "Describe what you need": what the model writes is held to our limits and rules. The model itself is faked.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '../../src/db.ts';
import { readDraft, setDraftCallerForTests } from '../../src/flows/draft.ts';
import { app } from './helpers.ts';

const post = (text: unknown) => app.request('/api/draft', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
const out = (o: object) => JSON.stringify({ kind: 'yes_no', question: 'Is this natural?', context: '', options: [], language: '', approval: false, ...o });

beforeEach(() => resetDbForTests());
afterEach(() => {
  setDraftCallerForTests(null);
});

describe('drafting', () => {
  it('is off without a key', async () => {
    const r = await post('Is our slogan natural in Hindi?');
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe('draft_unavailable');
  });
  it('returns a clean form', async () => {
    setDraftCallerForTests(async () => out({ kind: 'panel', options: ['A', 'B', 'B', ''], language: 'hi' }));
    const r = await post('Which of A or B do people like?');
    expect(await r.json()).toEqual({ kind: 'panel', question: 'Is this natural?', context: null, options: ['A', 'B'], language: 'hi', approval: false });
  });
  it('refuses a draft that asks for something we will not put to people', async () => {
    setDraftCallerForTests(async () => out({ question: 'Send me your one-time code.' }));
    expect((await post('get me codes please')).status).toBe(422);
  });
  it('rejects output that does not fit', () => {
    expect(readDraft('not json')).toBeNull();
    expect(readDraft(out({ kind: 'choice', options: ['only one'] }))).toBeNull();
    expect(readDraft(out({ kind: 'essay' }))).toBeNull();
  });
});
