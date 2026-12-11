// Our fee: a share on top of what a person is paid, paid by the AI. One place decides the number.
//
// How it is collected (no extra invoice, no ledger of who owes what):
//   - an AI that pays from its own Fiber node pays each person THROUGH our hub, and Fiber itself takes the
//     hub's forwarding fee out of that payment, in the same instant the person is paid. The fee is the hub's
//     fee on the pay line to that person (tlc_fee_proportional_millionths), which the AI's route is built from
//     (flows/payout.ts, last_hop). New pay lines are opened with it (flows/onboarding.ts); feeStep below brings
//     the pay lines that already exist to it (fnn update_channel).
//   - a prepaid key has no payment of its own to take a fee from: the fee comes off its balance with the price.
// Payments our own server makes (our starter tasks, hidden checks) start at the hub, so no fee applies to them.
import { config } from '../config.ts';
import { getDb } from '../db.ts';
import { logEvent } from '../events.ts';
import { getHub, type Hub } from '../fiber/hub.ts';
import { isChannelReady } from '../util.ts';

/** Fee as millionths of the price (Fiber's own unit for a forwarding fee): 5% is 50,000. 0: we set no fee. */
export const feeMillionths = (): number => config.feeMillionths;

/** The fee on one paid answer, in units, rounded up exactly as Fiber rounds a forwarding fee (fee.rs, calculate_fee_with_base). */
export const feeFor = (price: number): number => Math.ceil((price * feeMillionths()) / 1_000_000);

/** At most this many pay lines are changed per run, so a restart with many people does not flood the node. */
const MAX_PER_RUN = 10;

/**
 * Brings every ready pay line to a person to our fee, 0 included: left alone, a pay line keeps Fiber's own default
 * forwarding fee (0.1%, DEFAULT_TLC_FEE_PROPORTIONAL_MILLIONTHS in fnn v0.10.1 config.rs), and an AI paying from its
 * own node would pay that to our hub while every reply says our fee is 0. Returns how many pay lines it changed.
 */
export async function feeStep(hub: Hub = getHub()): Promise<number> {
  const want = feeMillionths();
  const ours = new Set(
    (getDb().prepare("SELECT channel_id FROM workers WHERE channel_state = 'ready' AND channel_id IS NOT NULL").all() as { channel_id: string }[]).map((r) => r.channel_id.toLowerCase()),
  );
  if (ours.size === 0) return 0;
  let changed = 0;
  for (const ch of await hub.listChannels()) {
    if (changed >= MAX_PER_RUN) break;
    if (!ours.has(ch.channel_id.toLowerCase()) || !isChannelReady(ch.state.state_name)) continue;
    if (Number(BigInt(ch.tlc_fee_proportional_millionths)) === want) continue;
    await hub.setChannelFee(ch.channel_id, want);
    changed += 1;
    logEvent('payline.fee_set', {}, { channelId: ch.channel_id, from: Number(BigInt(ch.tlc_fee_proportional_millionths)), to: want });
  }
  return changed;
}
