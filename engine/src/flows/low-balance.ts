// The low-balance alert: once a prepaid key's free balance falls under BALANCE_LOW_TASKS written tasks' worth, its
// webhooks get one balance.low event. It is armed again once the balance is back above that (after a top-up, a
// grant, or holds coming back). Checked right after anything that holds money, and after money comes in.
import { BALANCE_LOW_TASKS, COINS } from '../contract.ts';
import { getDb } from '../db.ts';
import { PAY } from '../coin.ts';
import { emitEvent } from './events-feed.ts';
import { isPrepaid, prepaidBalance } from './prepaid.ts';

export const lowLine = (): number => BALANCE_LOW_TASKS * COINS[PAY.id].prices.text;

/** Before a hold: if money came back since the alert (a job ended or was cancelled), arm it again, so the hold that
 *  follows can alert once more. */
export function rearmBalance(aiClientId: string): void {
  if (!isPrepaid(aiClientId)) return;
  if (prepaidBalance(aiClientId).available >= lowLine()) getDb().prepare('UPDATE ai_clients SET low_alerted = 0 WHERE id = ? AND low_alerted = 1').run(aiClientId);
}

export function noteBalance(aiClientId: string): void {
  if (!isPrepaid(aiClientId)) return;
  const low = prepaidBalance(aiClientId).available < lowLine();
  const db = getDb();
  if (low) {
    if (db.prepare('UPDATE ai_clients SET low_alerted = 1 WHERE id = ? AND low_alerted = 0').run(aiClientId).changes === 1) emitEvent(aiClientId, 'balance.low', null);
  } else {
    db.prepare('UPDATE ai_clients SET low_alerted = 0 WHERE id = ? AND low_alerted = 1').run(aiClientId);
  }
}
