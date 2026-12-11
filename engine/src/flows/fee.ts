// Our fee: a share on top of what a person is paid, paid by the AI. One place decides the number.
//
// How it is collected (no extra invoice, no ledger of who owes what):
//   - an AI that pays from its own Fiber node pays each person THROUGH our hub, and Fiber itself takes the
//     hub's forwarding fee out of that payment. The fee is the hub's fee on the pay line to the person
//     (tlc_fee_proportional_millionths), which the AI's route is built from (flows/payout.ts, last_hop).
//   - a prepaid key has no payment of its own to take a fee from: the fee comes off its balance with the price.
import { config } from '../config.ts';

/** Fee as millionths of the price (Fiber's own unit for a forwarding fee): 5% is 50,000. */
export const feeMillionths = (): number => config.feeMillionths;

/** The fee on one paid answer, in units, rounded up as Fiber rounds a forwarding fee. */
export const feeFor = (price: number): number => Math.ceil((price * feeMillionths()) / 1_000_000);
