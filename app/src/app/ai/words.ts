// Every sentence the "Be the AI" page can say about a step or an outcome.
// The server only sends step words and numbers; the sentences live here, so no text from
// anywhere else can appear on the page. Plain words only: pay line, wallet, practice money.
import { priceWords } from '@/lib/format';
import type { AnswerType, AnswerValue } from '@/lib/contract';
import type { Step } from './api';

/** A pay amount in the pay coin: "$0.04", "0.4 CKB" or "400 points". */
export const money = (units: number | null | undefined) => priceWords(units ?? 0);
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 });
/** A cap too big to read digit by digit, rounded: "about 5 billion points" instead of "4,999,952,604 points". */
export function moneyRounded(units: number): string {
  const exact = money(units);
  const lead = /^([\d,.]+)( .*)$/.exec(exact);
  const n = lead ? Number(lead[1]!.replace(/,/g, '')) : NaN;
  return lead && n >= 1_000_000 ? `about ${COMPACT.format(n)}${lead[2]}` : exact;
}
export const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`);

export function answerWords(type: AnswerType, value: AnswerValue | null | undefined, options: string[] | null): string {
  if (value === null || value === undefined) return 'no guess';
  if (type === 'yes_no') return value === true ? 'Yes' : 'No';
  if (type === 'choice' && typeof value === 'number') return options?.[value] ?? `Option ${value + 1}`;
  return String(value);
}

export const REASONS: Record<string, string> = {
  bad_request: 'The question was not valid. Check the options and the price.',
  price_too_low: 'Your max price is below what this kind of question costs. Nothing was asked.',
  price_above_max: 'The AI refused to pay: the price it was asked for is above its max price. No money moved.',
  offer_mismatch: 'The AI refused to pay: the payment request did not match what it was told. No money moved.',
  offer_invalid: 'The AI refused to pay: the payment request was not a valid one. No money moved.',
  too_many_offers: 'The AI refused to pay: it was asked to pay more people than it asked for. No money moved.',
  limit_per_payment: "Stopped by the AI's spending limit: this price is above the most it may pay at once. No money moved.",
  limit_per_window: "Stopped by the AI's spending limit: its budget for this hour is used up. No money moved.",
  limit_rate: "Stopped by the AI's spending limit: too many payments this hour. No money moved.",
  not_enough_money: "There is not enough money in the AI's pay line for this price. Nothing was asked of anyone.",
  wallet_offline: "The AI's wallet is not answering right now. Nothing was asked of anyone.",
  payment_failed: 'The payment did not go through. No money left the AI\'s wallet.',
  payment_timeout: 'The payment was still on its way when the AI stopped waiting.',
  answer_discarded: 'The AI paid, but what came back was not a valid answer, so it was thrown away. Nothing reached the AI.',
  no_majority: 'The AI paid, but the people did not agree, so no answer is given.',
  expired: 'Nobody answered in time. No money moved.',
  no_agreement: 'The people gave different answers, so there is no answer and nothing was paid.',
  already_settled: 'This question was already paid for.',
  wait_timeout: 'Nobody answered in time. No money moved.',
  aborted: 'Stopped.',
  unauthorized: 'The demo AI is not set up correctly on our side.',
  paused: 'New questions are paused for a moment. Try again soon.',
  too_many_open: 'Too many questions are still waiting for people. Try again in a minute.',
  server_unreachable: 'The demo AI could not reach our server.',
  server_error: 'Something went wrong on our side.',
};
export const reasonWords = (reason: string | undefined) => REASONS[reason ?? ''] ?? 'Something went wrong on our side.';

export type Tone = 'plain' | 'wait' | 'money' | 'bad';
export interface Line { title: string; detail: string | null; tone: Tone }

/** One timeline step as a sentence. Returns null for steps the page does not show on their own.
 *  `robot`: our demo robot gave the answer, so no sentence may call it a person. */
/** `sure`: a "buy until sure" question (how sure it must be, and the most people), so the story says so. */
export function stepLine(s: Step, robot = false, sure: { need: number; maxPeople: number } | null = null): Line | null {
  const nth = s.index !== undefined && s.index > 0 ? ` (person ${s.index + 1})` : '';
  switch (s.step) {
    case 'asked':
      return {
        title: 'Question sent to our server',
        detail: `Price: ${money(s.price)} per person. ${sure ? `People are asked one at a time until the answer is ${Math.round(sure.need * 100)}% sure, ${sure.maxPeople} at most.` : s.workers === 3 ? '3 people will answer.' : 'One person will answer.'}`,
        tone: 'plain',
      };
    case 'waiting':
      return {
        title: robot ? 'Waited for a person' : 'Waiting for a person to answer',
        detail: sure
          ? `${s.answers ?? 0} answered so far. More people are asked only while it is less than ${Math.round(sure.need * 100)}% sure. The AI has paid nothing yet.`
          : `${s.answers ?? 0} of ${s.needed ?? 1} answered so far. The AI has paid nothing yet.`,
        tone: 'wait',
      };
    case 'offer':
      return { title: 'Answer is in and it passed the check', detail: `It is locked. Our server asks ${money(s.total)} to unlock it.`, tone: 'plain' };
    case 'checked':
      return { title: `The AI's own wallet read the payment request${nth}`, detail: `${money(s.amount)}: not above the max price, and it matches what our server said.`, tone: 'plain' };
    case 'limit_ok':
      return { title: 'Spending limit: allowed', detail: `${money(s.left)} left in the AI's budget for this hour after this.`, tone: 'plain' };
    case 'paying':
      return null;
    case 'paid':
      return { title: `Paid${nth}`, detail: `${money(s.amount)} to ${robot ? 'the robot’s wallet' : 'the person'}, plus a ${money(s.fee)} fee. It took ${seconds(s.payMs ?? 0)}.`, tone: 'money' };
    case 'unlocked':
      return { title: `Answer unlocked${nth}`, detail: 'Paying is what opened it. It is a valid answer, so the AI may read it.', tone: 'money' };
    case 'discarded':
      return { title: `Answer thrown away${nth}`, detail: 'What came out of the lock was not a yes/no, a choice or a number.', tone: 'bad' };
    case 'proof_sent':
      return { title: 'Proof of payment sent', detail: robot ? 'The receipt is final.' : "The person's receipt is final.", tone: 'plain' };
    case 'photo':
      return s.ok
        ? { title: 'The photo arrived', detail: 'It is the very photo that was locked with the answer.', tone: 'money' }
        : { title: 'The photo could not be fetched', detail: 'The answer still stands.', tone: 'bad' };
    case 'refused':
      return { title: 'The AI said no', detail: reasonWords(s.reason), tone: 'bad' };
    case 'failed':
      return { title: 'It did not work', detail: reasonWords(s.reason), tone: 'bad' };
    default:
      return null;
  }
}
