'use client';
// "Check it yourself": the visitor's own browser proves that this payment is what unlocked this answer,
// using only the numbers on the receipt. Nothing here asks our server; a visitor who distrusts us can
// redo the same two steps with any tool (sha256 of the key = proof code; the key opens the locked answer).
//
// Why it holds: the worker's wallet locked the answer with a fresh key and put only the key's fingerprint
// (the payment hash) in its invoice. Fiber gives the key to the payer only when the money arrives, so
// the payer could not read the answer before paying, and the worker could not be paid without handing
// over the key that opens it.

import { useState } from 'react';
import type { AnswerType, AnswerValue, PaymentView, SwapProof } from '@/lib/contract';
import { answerText } from '@/lib/format';
import { fromHex, strip0x, toHex } from '@/wallet/hex';
import { Button } from './ui/button';
import { AlertIcon, CheckIcon, ShieldIcon } from './ui/icons';

type StepResult = { ok: true; detail: string } | { ok: false; detail: string };
interface Outcome {
  keyFits: StepResult;
  opens: StepResult | null; // null when the first step already failed
  ms: number;
}

/** Copies into a fresh ArrayBuffer: Web Crypto wants a plain buffer, not a view into a bigger one. */
const buf = (hex: string): ArrayBuffer => fromHex(hex).slice().buffer;

async function check(proof: SwapProof, p: PaymentView): Promise<Outcome> {
  const t0 = performance.now();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf(proof.preimage)));
  const keyFits = strip0x(toHex(digest)) === strip0x(proof.paymentHash).toLowerCase();
  if (!keyFits) {
    return { keyFits: { ok: false, detail: 'The key does not match the proof code. This receipt is not consistent.' }, opens: null, ms: performance.now() - t0 };
  }

  let opens: StepResult;
  try {
    const key = await crypto.subtle.importKey('raw', buf(proof.preimage), { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(proof.iv) }, key, buf(proof.ciphertext));
    const locked = JSON.parse(new TextDecoder().decode(plain)) as { taskId?: string; type?: AnswerType; value?: AnswerValue };
    const same = locked.taskId === p.taskId && locked.type === p.answerType && locked.value === p.answer;
    const opened = answerText(locked.value ?? null, p.answerType, p.options);
    opens = same
      ? { ok: true, detail: `It opened to "${opened}", the same answer shown above, for this same question.` }
      : { ok: false, detail: `It opened to "${opened}", which is not the answer shown above.` };
  } catch {
    opens = { ok: false, detail: 'The key did not open the locked answer.' };
  }
  return { keyFits: { ok: true, detail: 'The key matches the payment’s proof code exactly.' }, opens, ms: performance.now() - t0 };
}

export function SwapCheck({ proof, payment }: { proof: SwapProof; payment: PaymentView }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      setOutcome(await check(proof, payment));
    } finally {
      setBusy(false);
    }
  };

  const allOk = outcome?.keyFits.ok && outcome.opens?.ok;

  return (
    <section className="slip-rule mt-6 pt-5" aria-labelledby="swap-check-title">
      <h2 id="swap-check-title" className="flex items-center gap-2 font-display text-lg font-bold tracking-tight">
        <ShieldIcon className="size-5 text-money" />
        Check it yourself
      </h2>
      <p className="mt-1 text-sm leading-6 text-ink-2">
        You don’t have to trust us. The worker’s wallet locked the answer with a key, and the payment network hands
        that key to the payer only when the money arrives. Your browser can check both halves from the numbers on
        this receipt.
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
          <Step n={1} title="The key fits the payment’s proof code" result={outcome.keyFits} />
          {outcome.opens && <Step n={2} title="The key opens the locked answer" result={outcome.opens} />}
          {allOk ? (
            <li className="rounded-control border border-money/40 bg-money-soft p-3 text-sm leading-6">
              <p className="font-semibold">So nobody could cheat.</p>
              <p className="text-ink-2">
                {payment.payer === 'ai' ? 'The AI' : 'The payer'} could not read the answer without paying, and the
                worker could not be paid without handing over the key to it. Checked in your browser in{' '}
                <span className="font-mono tabular-nums">{Math.max(1, Math.round(outcome.ms))} ms</span>, without
                asking our server.
              </p>
            </li>
          ) : (
            <li className="rounded-control border border-bad/40 bg-bad-soft p-3 text-sm leading-6 text-bad">
              The check failed, so this receipt does not prove the payment unlocked the answer.
            </li>
          )}
        </ol>
      )}

      <details className="mt-4 text-sm">
        <summary className="cursor-pointer rounded-control text-ink-2 hover:text-ink">The raw numbers, to check with your own tools</summary>
        <dl className="mt-3 space-y-2">
          <Raw term="Proof code (payment hash)" value={proof.paymentHash} />
          <Raw term="Key (payment preimage, also the AES-256-GCM key)" value={proof.preimage} />
          <Raw term="Locked answer (AES-256-GCM, tag at the end)" value={proof.ciphertext} />
          <Raw term="Lock nonce (IV)" value={proof.iv} />
          <Raw term="The worker wallet’s invoice (any Fiber node’s parse_invoice reads it)" value={proof.invoice} />
        </dl>
        <p className="mt-3 text-xs leading-5 text-ink-3">
          Step 1: SHA-256 of the key equals the proof code. Step 2: AES-256-GCM decrypt of the locked answer with the
          key and nonce gives {'{ taskId, answerId, type, value }'}. Step 3, for full proof that this exact payment happened: the invoice
          is signed by the worker’s wallet and names this proof code and amount; any Fiber node can read it.
        </p>
      </details>
    </section>
  );
}

function Step({ n, title, result }: { n: number; title: string; result: StepResult }) {
  return (
    <li className="flex gap-3">
      <span
        className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full ${result.ok ? 'bg-money text-on-money' : 'bg-bad text-on-money'}`}
        aria-label={result.ok ? 'passed' : 'failed'}
      >
        {result.ok ? <CheckIcon className="size-4" /> : <AlertIcon className="size-4" />}
      </span>
      <div>
        <p className="font-semibold">
          {n}. {title}
        </p>
        <p className="text-sm text-ink-2">{result.detail}</p>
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
