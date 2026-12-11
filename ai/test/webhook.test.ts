import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhook } from '../src/index.ts';

const secret = 'whsec_test';
const body = JSON.stringify({ id: 7, type: 'question.settled', taskId: 't_1', state: 'settled', at: 1 });
const sign = (t: number, b = body, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${b}`).digest('hex')}`;

describe('verifyWebhook', () => {
  it('accepts a fresh call signed with the secret', () => {
    const now = 1_800_000_000_000;
    expect(verifyWebhook(body, sign(now), secret, now)).toMatchObject({ id: 7, type: 'question.settled' });
  });
  it('refuses a changed body, another secret, an old call, or no header', () => {
    const now = 1_800_000_000_000;
    expect(verifyWebhook(body.replace('settled', 'expired'), sign(now), secret, now)).toBeNull();
    expect(verifyWebhook(body, sign(now, body, 'whsec_other'), secret, now)).toBeNull();
    expect(verifyWebhook(body, sign(now - 6 * 60_000), secret, now)).toBeNull();
    expect(verifyWebhook(body, undefined, secret, now)).toBeNull();
    expect(verifyWebhook(body, 't=1,v1=zz', secret, now)).toBeNull();
  });
});
