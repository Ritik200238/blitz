// A key for an outside AI builder, with no one from our team in the loop: POST /api/ai-keys.
// It makes a prepaid key (our hub pays the people, the balance pays for it) and puts a small test balance on it,
// enough for a builder to try the one-call API from their own code. Test money only.
//
// Limits, because this is a public door that spends our test coins and puts a stranger's words in front of people:
//   - a small balance (SELF_SERVE_QUESTIONS yes/no questions' worth, and one 15-minute job paid by the hour at
//     our least hourly pay, so a builder can see "paid while you work" too),
//   - a few keys per person per day, and a cap on all self-serve keys per day,
//   - a switch to turn it off (SELF_SERVE_KEYS=0),
//   - every key is named and listed on the admin page; the team can turn its prepaid use off there.
//
// It is a TEST AI (is_demo = 1): when no person takes its question, our labelled demo robot answers, so a builder's
// first call always gets an answer. The robot guesses at random and every receipt says so. A paying AI is never
// given a random answer: this door only ever makes test keys with test money.
import { createHash } from 'node:crypto';
import { PAY } from '../coin.ts';
import { config } from '../config.ts';
import { hourlyLeast, UNITS_PER_COIN } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { fail } from '../session.ts';
import { createAiClient } from './ask.ts';
import { grantBalance, setPrepaid } from './prepaid.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT = 'ai_client.self_serve';

/** A free key can pay one job paid by the hour this long, at our least hourly pay. */
export const SELF_SERVE_JOB_MINUTES = 15;

/** The value a stranger's key starts with, in whole coins: yes/no questions at today's price, and one short hourly job. */
export const selfServeCoins = (): number =>
  (config.SELF_SERVE_QUESTIONS * PAY.prices.yes_no + Math.ceil((hourlyLeast(PAY) * SELF_SERVE_JOB_MINUTES) / 60)) / UNITS_PER_COIN;

/** One-way hash of the caller's address, so we can count per person without keeping the address. */
const person = (ip: string): string => createHash('sha256').update(`blitz-self-serve:${ip}`).digest('hex').slice(0, 24);

export interface SelfServeKey {
  id: string;
  apiKey: string;
  coin: string;
  unitsPerCoin: number;
  balance: number;
  questions: number;
}

export function issueSelfServeKey(name: unknown, ip: string): SelfServeKey {
  if (!config.SELF_SERVE_KEYS) fail(403, 'self_serve_off', 'Free test keys are switched off right now. Ask the Blitz team for one.');
  if (typeof name !== 'string' || name.trim() === '' || [...name.trim()].length > 80) {
    fail(422, 'bad_name', 'Send { name }: what to call this key, 1 to 80 characters.');
  }
  const db = getDb();
  const since = now() - DAY_MS;
  const who = person(ip);
  const all = (db.prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND at > ?').get(EVENT, since) as { n: number }).n;
  if (all >= config.MAX_SELF_SERVE_KEYS_PER_DAY) {
    fail(429, 'self_serve_full', 'Today\'s free test keys are all given out. Try again tomorrow, or ask the Blitz team for one.');
  }
  const mine = (db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = ? AND at > ? AND json_extract(data, '$.person') = ?").get(EVENT, since, who) as { n: number }).n;
  if (mine >= config.SELF_SERVE_KEYS_PER_PERSON_PER_DAY) {
    fail(429, 'self_serve_limit', 'You already made a free test key today. Use that one, or try again tomorrow.');
  }

  // One unit: a key must never exist without its balance and its count against the daily limits.
  const { made, balance } = db.transaction(() => {
    const made = createAiClient(`${(name as string).trim()} (self-serve)`, { isDemo: true });
    setPrepaid(made.id, true);
    const { balance } = grantBalance(made.id, selfServeCoins(), 'self-serve test balance');
    logEvent(EVENT, {}, { aiClientId: made.id, person: who });
    return { made, balance };
  })();
  return {
    id: made.id,
    apiKey: made.apiKey,
    coin: PAY.id,
    unitsPerCoin: UNITS_PER_COIN,
    balance,
    questions: config.SELF_SERVE_QUESTIONS,
  };
}
