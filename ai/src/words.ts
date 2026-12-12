// Timeline steps in plain words, for the command line and logs.
// Only step words and numbers go in, so only our own sentences come out.
import type { Step } from './client/types.ts';
import { REASON_TEXT } from './client/types.ts';
import { SHANNONS_PER_CKB, type CoinId } from './wire.ts';

const SYMBOL: Record<CoinId, string> = { ckb: 'CKB', rusd: 'RUSD', cwbtc: 'cWBTC' };
const NOTE: Record<CoinId, string> = {
  ckb: 'Practice money (CKB testnet).',
  rusd: 'Test dollars (RUSD on CKB testnet).',
  cwbtc: 'Test tokens (cWBTC on CKB testnet).',
};
let unit: CoinId = 'ckb';

/** The coin amounts are written in (AI_COIN). Set once at start, from the settings. */
export function setMoneyUnit(coin: CoinId): void {
  unit = coin;
}
export const moneySymbol = (): string => SYMBOL[unit];
/** One plain sentence on what the money is. */
export const moneyNote = (): string => NOTE[unit];

/**
 * 300000000 -> "3 CKB", 300 -> "0.000003 cWBTC", 1 -> "0.00000001 cWBTC": an amount in the smallest unit, in the coin
 * set above. Written out in full: plain division would print 1 unit as "1e-8".
 */
export const ckbText = (units: number | undefined): string => {
  const whole = (units ?? 0) / SHANNONS_PER_CKB;
  const text = Number.isInteger(whole) ? String(whole) : whole.toFixed(8).replace(/0+$/, '');
  return `${text} ${SYMBOL[unit]}`;
};
export const moneyText = ckbText;

/** " 3 people online now, usually answered in about 12 s." Empty when the server sent no estimate. */
/** 40 s, 3 min, 2 h: a wait in the unit a person would use. */
export function waitText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 90) return `${min} min`;
  return `${Math.round((min / 60) * 10) / 10} h`;
}

function speedText(s: Step): string {
  if (s.online === undefined) return '';
  const who =
    s.online > 0
      ? ` ${s.online} ${s.online === 1 ? 'person' : 'people'} online now`
      : s.demoOnline
        ? ' Nobody online now; our demo worker answers if nobody does'
        : ' Nobody online now';
  const usual = s.usualMs === undefined ? ', not enough answers yet to say how fast' : `, usually answered in about ${waitText(s.usualMs)}`;
  return `${who}${usual}.`;
}

export function describeStep(s: Step): string {
  const nth = s.index === undefined ? '' : ` #${s.index + 1}`;
  switch (s.step) {
    case 'asked':
      return s.need === undefined
        ? `Asked. Price: ${ckbText(s.price)} per person, ${s.workers ?? 1} ${s.workers === 1 ? 'person' : 'people'} needed.${speedText(s)}`
        : `Asked. Price: ${ckbText(s.price)} per person. People are asked one at a time until it is ${Math.round(s.need * 100)}% sure.${speedText(s)}`;
    case 'waiting':
      return s.confidence === undefined
        ? `Waiting for a person... (${s.answers ?? 0} of ${s.needed ?? 1} answered)`
        : `${s.answers ?? 0} answered, ${Math.round(s.confidence * 100)}% sure so far: not sure enough, asking ${Math.max(1, (s.needed ?? 1) - (s.answers ?? 0))} more...`;
    case 'offer':
      return `Answer ready. The server asks ${ckbText(s.total)} for ${s.count ?? 1} answer${s.count === 1 ? '' : 's'}.`;
    case 'checked':
      return `Invoice${nth} read by the AI's own wallet: ${ckbText(s.amount)}, within the max price, matches the offer.`;
    case 'limit_ok':
      return `Spending limit: allowed. ${ckbText(s.left)} left this hour after this.`;
    case 'paying':
      return `Paying${nth}: ${ckbText(s.amount)}...`;
    case 'paid':
      return `Paid${nth}: ${ckbText(s.amount)} + ${ckbText(s.fee)} fee, in ${s.payMs ?? 0} ms.`;
    case 'unlocked':
      return `Answer${nth} unlocked by the payment, and it is a valid answer.`;
    case 'discarded':
      return `Answer${nth} unlocked, but it is not a valid answer. Thrown away.`;
    case 'charged':
      return `Our hub paid ${s.count ?? 1} ${s.count === 1 ? 'person' : 'people'}: ${ckbText(s.total)} came off the prepaid balance.`;
    case 'proof_sent':
      return `Proof of payment sent. ${s.count ?? 1} receipt${s.count === 1 ? '' : 's'} final.`;
    case 'photo':
      return s.ok ? `Photo${nth} received, and it is the one that was locked with the answer.` : `Photo${nth} could not be fetched.`;
    case 'refused':
    case 'failed':
      return `${s.step === 'refused' ? 'REFUSED' : 'FAILED'}${nth}: ${s.reason ? REASON_TEXT[s.reason] : 'unknown reason'}`;
    case 'done':
      return s.ok ? 'Done.' : 'Done (no answer).';
  }
}
