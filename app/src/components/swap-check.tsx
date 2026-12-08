'use client';
// "Check it yourself": the visitor's own browser checks the receipt's numbers, without asking our server or a
// Fiber node: the wallet named on the receipt signed an invoice for this amount and this payment hash, the key
// fits that hash, and the key opens exactly the answer shown.
//
// What it cannot prove, and the text says so: that money moved. Holding the key shows a payment settled only
// if the key came from the payment; the worker's own wallet also knows it. Outsiders cannot see settled
// payments on Fiber, so "it was paid" stays our record.

import { useState } from 'react';
import type { AnswerType, AnswerValue, PaymentView, SwapProof } from '@/lib/contract';
import { readFiberInvoice, scriptMoleculeHex } from '@/lib/fiber-invoice';
import { COINS } from '@/lib/contract';
import { answerText, coinInfo, coinsLabel, shortId } from '@/lib/format';
import { fromHex, strip0x, toHex } from '@/wallet/hex';
import { Button } from './ui/button';
import { AlertIcon, CheckIcon, ShieldIcon } from './ui/icons';

interface Step {
  title: string;
  ok: boolean;
  detail: string;
}
interface Outcome {
  steps: Step[];
  ms: number;
}

/** Copies into a fresh ArrayBuffer: Web Crypto wants a plain buffer, not a view into a bigger one. */
const buf = (hex: string): ArrayBuffer => fromHex(hex).slice().buffer;
const sameHex = (a: string, b: string) => strip0x(a).toLowerCase() === strip0x(b).toLowerCase();

function invoiceStep(proof: SwapProof, p: PaymentView, workerPubkey: string): Step {
  const title = 'The worker’s wallet asked for this payment';
  try {
    const inv = readFiberInvoice(proof.invoice);
    const problems = [
      inv.signer === null || !sameHex(inv.signer, workerPubkey) ? 'it was not signed by the worker’s wallet' : null,
      inv.currency !== 'Fibt' ? 'it is not for the test network' : null,
      // With Fiber's default ckb_hash the proof code is not sha256 of the key, so the key could never unlock it.
      inv.hashAlgorithm !== 'sha256' ? 'its proof code is not the sha256 kind the lock needs' : null,
      inv.amount !== BigInt(p.amount) ? 'it asks for a different amount' : null,
      inv.udtScriptHex !== (COINS[p.coin]?.udt ? scriptMoleculeHex(COINS[p.coin].udt!) : null) ? 'it asks for a different coin' : null,
      !sameHex(inv.paymentHash, proof.paymentHash) ? 'it carries a different proof code' : null,
    ].filter(Boolean);
    if (problems.length) return { title, ok: false, detail: `The invoice does not match: ${problems.join(', ')}.` };
    return {
      title,
      ok: true,
      detail: `Its invoice is signed by wallet ${shortId(workerPubkey, 8, 6)}, asks for ${coinsLabel(p.amount, coinInfo(p.coin))}, and names this proof code.`,
    };
  } catch (e) {
    return { title, ok: false, detail: `The invoice could not be read: ${(e as Error).message}.` };
  }
}

async function keyStep(proof: SwapProof): Promise<Step> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf(proof.preimage)));
  return sameHex(toHex(digest), proof.paymentHash)
    ? { title: 'The key matches the payment’s proof code', ok: true, detail: 'Fiber gives this key to the payer only when the money arrives.' }
    : { title: 'The key matches the payment’s proof code', ok: false, detail: 'The key does not match the proof code.' };
}

async function openStep(proof: SwapProof, p: PaymentView): Promise<Step> {
  const title = 'The key opens the locked answer';
  try {
    const key = await crypto.subtle.importKey('raw', buf(proof.preimage), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(proof.iv) }, key, buf(proof.ciphertext));
    const locked = JSON.parse(new TextDecoder().decode(plain)) as { taskId?: string; type?: AnswerType; value?: AnswerValue; photo?: string };
    const opened = answerText(locked.value ?? null, p.answerType, p.options);
    return locked.taskId === p.taskId && locked.type === p.answerType && locked.value === p.answer
      ? {
          title,
          ok: true,
          detail: `It opened to "${opened}", the same answer shown above, for this same question.${
            locked.photo ? ' It also holds the fingerprint of the photo sent with it; the photo itself goes only to the payer.' : ''
          }`,
        }
      : { title, ok: false, detail: `It opened to "${opened}", which is not the answer shown above.` };
  } catch {
    return { title, ok: false, detail: 'The key did not open the locked answer.' };
  }
}

async function check(proof: SwapProof, p: PaymentView, workerPubkey: string): Promise<Outcome> {
  const t0 = performance.now();
  const steps: Step[] = [];
  for (const next of [async () => invoiceStep(proof, p, workerPubkey), () => keyStep(proof), () => openStep(proof, p)]) {
    const step = await next();
    steps.push(step);
    if (!step.ok) break; // later steps mean nothing once one fails
  }
  return { steps, ms: performance.now() - t0 };
}

export function SwapCheck({ proof, payment, workerPubkey }: { proof: SwapProof; payment: PaymentView; workerPubkey: string }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      setOutcome(await check(proof, payment, workerPubkey));
    } finally {
      setBusy(false);
    }
  };

  const allOk = outcome !== null && outcome.steps.length === 3 && outcome.steps.every((s) => s.ok);

  return (
    <section className="slip-rule mt-6 pt-5" aria-labelledby="swap-check-title">
      <h2 id="swap-check-title" className="flex items-center gap-2 font-display text-lg font-bold tracking-tight">
        <ShieldIcon className="size-5 text-money" />
        Check it yourself
      </h2>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        The worker’s wallet locked the answer with a key, and the payment network hands that key to the payer only
        when the money arrives. Your browser can check how the payment and the answer fit together, from the numbers
        on this receipt alone.
      </p>

      {!outcome && (
        <div className="mt-4">
          <Button variant="secondary" size="md" busy={busy} onClick={() => void run()}>
            Check in my browser
          </Button>
        </div>
      )}

      {outcome && (
        <ol className="mt-4 space-y-3" aria-live="polite">
          {outcome.steps.map((s, i) => (
            <StepRow key={s.title} n={i + 1} step={s} />
          ))}
          {allOk ? (
            <li className="rounded-control border border-money/40 bg-money-soft p-3 text-sm leading-6">
              <p className="font-semibold">This answer is exactly what this payment’s key unlocks.</p>
              <p className="text-ink-2">
                So {payment.payer === 'ai' ? 'the AI' : 'the payer'} could not read it before paying, and the worker
                could not be paid without handing it over. Checked in your browser in{' '}
                <span className="font-mono tabular-nums">{Math.max(1, Math.round(outcome.ms))} ms</span>, without
                asking our server. That the payment itself went through is our record: a payment network does not
                let outsiders see settled payments.
              </p>
            </li>
          ) : (
            <li className="rounded-control border border-bad/40 bg-bad-soft p-3 text-sm leading-6 text-bad">
              The check failed: these numbers do not fit together.
            </li>
          )}
        </ol>
      )}

      <details className="mt-4 text-sm">
        <summary className="cursor-pointer rounded-control text-ink-2 hover:text-ink">The raw numbers, to check with your own tools</summary>
        <dl className="mt-3 space-y-2">
          <Raw term="The worker wallet’s signed invoice (Fiber, bech32m)" value={proof.invoice} />
          <Raw term="Proof code (payment hash)" value={proof.paymentHash} />
          <Raw term="Key (payment preimage, also the AES-256-GCM key)" value={proof.preimage} />
          <Raw term="Locked answer (AES-256-GCM, tag at the end)" value={proof.ciphertext} />
          <Raw term="Lock nonce (IV)" value={proof.iv} />
        </dl>
        <p className="mt-3 text-xs leading-5 text-ink-3">
          Step 1: any Fiber node’s parse_invoice shows the payment hash and amount; the signature recovers the
          worker’s wallet. Step 2: SHA-256 of the key equals the payment hash. Step 3: AES-256-GCM decrypt of the
          locked answer with the key and nonce gives {'{ taskId, answerId, type, value }'} (a photo answer adds the
          photo’s SHA-256).
        </p>
      </details>
    </section>
  );
}

function StepRow({ n, step }: { n: number; step: Step }) {
  return (
    <li className="flex gap-3">
      <span
        className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-on-money ${step.ok ? 'bg-money' : 'bg-bad'}`}
        aria-label={step.ok ? 'passed' : 'failed'}
      >
        {step.ok ? <CheckIcon className="size-4" /> : <AlertIcon className="size-4" />}
      </span>
      <div>
        <p className="font-semibold">
          {n}. {step.title}
        </p>
        <p className="text-sm text-ink-2">{step.detail}</p>
      </div>
    </li>
  );
}

function Raw({ term, value }: { term: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-ink-3">{term}</dt>
      <dd className="break-all font-mono text-xs">{value}</dd>
    </div>
  );
}
