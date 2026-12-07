// Proves the AI node can pay the hub: the hub makes an invoice, the AI pays it, and we time it.
// Uses the same invoice shape as the product's fair swap (a secret key as payment_preimage,
// sha256), and checks that paying really hands the payer that key.
//
//   node pay-test.mjs                    one payment of 0.05 CKB
//   node pay-test.mjs --count=10 --amount=0.05
import crypto from 'node:crypto';
import { rpcUrl } from './lib/paths.mjs';
import { fiber, hex, shannons, toCkb, sleep, channelsWith, isReady } from './lib/rpc.mjs';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const amountCkb = arg('amount', '0.05');
const count = Number(arg('count', '1'));
const AI = rpcUrl('ai');
const HUB = rpcUrl('hub');

const hub = await fiber(HUB, 'node_info');
const lineBefore = (await channelsWith(AI, hub.pubkey)).find(isReady);
if (!lineBefore) throw new Error('no ready AI -> hub pay line. Run: node open-ai-channel.mjs');
console.log(`AI side of the pay line before: ${toCkb(lineBefore.local_balance)} CKB`);

const times = [];
let failures = 0;
for (let i = 1; i <= count; i++) {
  const key = '0x' + crypto.randomBytes(32).toString('hex');
  const expectedHash = '0x' + crypto.createHash('sha256').update(Buffer.from(key.slice(2), 'hex')).digest('hex');
  const invoice = await fiber(HUB, 'new_invoice', {
    amount: hex(shannons(amountCkb)), currency: 'Fibt', description: `ops pay-test ${i}`,
    payment_preimage: key, hash_algorithm: 'sha256', expiry: hex(600),
  });

  const t0 = performance.now();
  const sent = await fiber(AI, 'send_payment', { invoice: invoice.invoice_address });
  let payment = sent;
  while (payment.status !== 'Success' && payment.status !== 'Failed' && performance.now() - t0 < 60_000) {
    await sleep(25);
    payment = await fiber(AI, 'get_payment', { payment_hash: sent.payment_hash });
  }
  const ms = Math.round(performance.now() - t0);

  // Independent signs that the money really moved, not just that a call returned.
  // The payer sees "Success" a moment before the hub marks its invoice paid (seen on the first
  // run: Success after 63 ms, invoice not yet "Paid"), so give the hub a few seconds.
  let hubInvoice = await fiber(HUB, 'get_invoice', { payment_hash: sent.payment_hash });
  while (hubInvoice.status !== 'Paid' && performance.now() - t0 < 10_000) {
    await sleep(25);
    hubInvoice = await fiber(HUB, 'get_invoice', { payment_hash: sent.payment_hash });
  }
  const hubPaidMs = Math.round(performance.now() - t0);
  const checks = {
    paymentSuccess: payment.status === 'Success',
    hashIsSha256OfKey: sent.payment_hash === expectedHash,
    payerGotTheKey: payment.payment_preimage === key,
    hubInvoicePaid: hubInvoice.status === 'Paid',
  };
  const ok = Object.values(checks).every(Boolean);
  if (ok) times.push(ms); else failures += 1;
  console.log(`payment ${i}: ${amountCkb} CKB AI -> hub  ${ok ? 'SUCCESS' : 'FAILED'} in ${ms} ms (hub shows it paid at ${hubPaidMs} ms)  fee ${toCkb(payment.fee)} CKB  ${ok ? '' : JSON.stringify({ ...checks, status: payment.status, error: payment.failed_error })}`);
}

// The pay line's balance settles a moment after the payment reports success.
const expectedMove = Number(shannons(amountCkb)) / 1e8 * times.length;
let lineAfter;
for (let i = 0; i < 100; i++) {
  lineAfter = (await channelsWith(AI, hub.pubkey)).find(isReady);
  if (lineAfter && toCkb(lineBefore.local_balance) - toCkb(lineAfter.local_balance) >= expectedMove - 1e-9) break;
  await sleep(50);
}
console.log(`AI side of the pay line after: ${toCkb(lineAfter.local_balance)} CKB (moved ${(toCkb(lineBefore.local_balance) - toCkb(lineAfter.local_balance)).toFixed(8)} CKB)`);
if (times.length > 1) {
  const sorted = [...times].sort((a, b) => a - b);
  console.log(`times: fastest ${sorted[0]} ms, middle ${sorted[Math.floor(sorted.length / 2)]} ms, slowest ${sorted.at(-1)} ms over ${times.length} payments`);
}
process.exit(failures ? 1 : 0);
