'use client';
// What an AI builder needs, on the page the menu calls "For AI builders": the one call, and where the kit lives.
// The sample is the real API of ../ai (blitz-ask-human); amounts are in this site's pay coin.

import { useState, useSyncExternalStore } from 'react';
import type { AiKeyRes } from '@/lib/contract';
import { priceWords, SCREEN_COIN } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

const KIT_URL = 'https://github.com/Ritik200238/blitz/tree/main/ai';
// Not on npm: say so, or a builder installs whatever a stranger may publish under this name.
const INSTALL = `git clone https://github.com/Ritik200238/blitz
npm install --prefix blitz/ai
npm install ./blitz/ai
# Node 22.6 or newer: node --experimental-strip-types your-ai.mjs`;

const noChange = () => () => {};

export function ConnectYourAi() {
  // The address this site is open at: its /api is passed through to the engine, so the kit can use it as it is.
  const origin = useSyncExternalStore(noChange, () => window.location.origin, () => 'https://this-site');
  const price = SCREEN_COIN.prices.yes_no;

  const sample = `import { createAskHuman } from 'blitz-ask-human';

const blitz = createAskHuman({
  engineUrl: '${origin}',
  apiKey: process.env.BLITZ_API_KEY,
  coin: '${SCREEN_COIN.id}',
  // Amounts are whole ${SCREEN_COIN.id === 'ckb' ? 'shannons' : 'smallest units of the coin'}.
  limit: { maxPerPayment: ${price * 10}, maxPerWindow: ${price * 100} },
});

const r = await blitz.askHuman({
  question: 'Does this Spanish line sound natural?',
  context: 'Su pedido ya está en camino.',
  answerType: 'yes_no',
  language: 'es',
  maxPrice: ${price}, // ${priceWords(price)}
});

if (r.ok) console.log(r.answer, r.receipts); // true or false, never text
else console.log('no answer:', r.reason);`;

  return (
    <section id="connect" aria-labelledby="connect-title" className="scroll-mt-6">
      <h2 id="connect-title" className="text-3xl font-extrabold text-ink">Connect your own AI</h2>
      <p className="mt-1 text-ink-2">
        One call from your code, or one tool inside an assistant that speaks MCP. With a prepaid key you run no Fiber
        node; with your own node, the answer stays locked until your wallet pays. Make a free test key below, or ask
        the Blitz team for one with a bigger balance.
      </p>
      <FreeKey />
      <p className="mt-3 text-sm text-ink-2">
        Have a key? <a href="/ai/questions" className="font-semibold underline underline-offset-2">See your questions, answers and balance</a>, or{' '}
        <a href="/ai/jobs" className="font-semibold underline underline-offset-2">post and run jobs</a> (people paid at each check-in).
        Building an agent? It can learn the whole API from <a href="/llms.txt" className="font-semibold underline underline-offset-2">/llms.txt</a>.
      </p>
      <p className="mt-3 text-sm text-ink-2">
        The kit is not on npm yet. Install it from our repository, in your project&apos;s folder:
      </p>
      <pre tabIndex={0} aria-label="Install commands" className="mt-2 overflow-x-auto rounded-card bg-night p-4 text-sm leading-6 text-white">
        <code>{INSTALL}</code>
      </pre>
      <pre tabIndex={0} aria-label="Code sample" className="mt-3 overflow-x-auto rounded-card bg-night p-4 text-sm leading-6 text-white">
        <code>{sample}</code>
      </pre>
      <h3 className="mt-6 text-xl font-extrabold text-ink">Or no code at all: our hosted MCP server</h3>
      <p className="mt-1 text-sm text-ink-2">
        Any assistant that speaks MCP can ask a person with just our address and your key. It pays from the key&apos;s
        prepaid balance. In Claude Code:
      </p>
      <pre tabIndex={0} aria-label="Hosted MCP command" className="mt-2 overflow-x-auto rounded-card bg-night p-4 text-sm leading-6 text-white">
        <code>{`claude mcp add --transport http blitz ${origin}/mcp --header "Authorization: Bearer <your key>"`}</code>
      </pre>
      <p className="mt-3 text-sm text-ink-2">
        An app that takes only an address (no header) can use <code className="break-all">{`${origin}/mcp/k/<your key>`}</code>. The key is then part of
        the address, so give that app its own extra key (<code>POST /api/keys</code>, same balance): you can switch it off on its own.
      </p>
      <p className="mt-3 text-sm">
        <a href={KIT_URL} className="hit font-semibold underline underline-offset-2">Get the kit and the local MCP server</a>
      </p>
    </section>
  );
}

/** Makes a free prepaid test key. The key is shown once; only its hash is kept on our side. */
function FreeKey() {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [key, setKey] = useState<AiKeyRes | null>(null);

  async function make(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch('/api/ai-keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const body = (await res.json().catch(() => null)) as (AiKeyRes & { message?: string }) | null;
      if (res.ok && body && 'apiKey' in body) setKey(body);
      else setProblem(body?.message ?? 'Could not make a key. Please try again.');
    } catch {
      setProblem('Could not reach our server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-card border-2 border-ink bg-card p-5 shadow-[5px_5px_0_var(--ink)]">
      <h3 className="text-2xl font-extrabold">Get a free test key</h3>
      {key ? (
        <div className="mt-3 space-y-3">
          <Notice tone="good" title="Your key. It is shown only once: copy it now.">
            <p>
              It comes with test money for about {key.questions} yes/no questions and one 15-minute job paid by the hour. Our hub pays the people, so you run no
              Fiber node.
            </p>
          </Notice>
          <pre tabIndex={0} aria-label="Your API key" className="overflow-x-auto rounded-card bg-night p-4 text-sm leading-6 text-white">
            <code>{`export BLITZ_API_KEY=${key.apiKey}`}</code>
          </pre>
          <p className="text-sm text-ink-2">
            Then run the sample below unchanged. A person answers if one is online; otherwise our demo robot does, with
            a random guess, and the receipt says so. Test money only; a key is for one builder, and our team can switch it
            off.
          </p>
        </div>
      ) : (
        <form onSubmit={make} className="mt-3 flex flex-col gap-3">
          <div>
            <label htmlFor="key-name" className="mb-1 block text-sm font-medium text-ink-2">
              What is it for?
            </label>
            <input
              id="key-name"
              className="h-11 w-full rounded-control border border-line-strong bg-card px-3 text-base text-ink placeholder:text-ink-3"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder="For example: my shop assistant"
              autoComplete="off"
            />
          </div>
          {problem && (
            <p className="rounded-control bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">
              {problem}
            </p>
          )}
          <Button type="submit" size="md" className="self-start" disabled={busy || name.trim() === ''}>
            {busy ? 'Making your key…' : 'Make my test key'}
          </Button>
          <p className="text-sm text-ink-3">
            Test money only. One or two keys per person per day, so keep the key safe. Your questions go to real people,
            so ask things you would be happy to have read. If no one picks a question up, our demo robot answers: it
            guesses at random, and the receipt says so.
          </p>
        </form>
      )}
    </div>
  );
}
