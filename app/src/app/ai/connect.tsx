'use client';
// What an AI builder needs, on the page the menu calls "For AI builders": the one call, and where the kit lives.
// The sample is the real API of ../ai (blitz-ask-human); amounts are in this site's pay coin.

import { useSyncExternalStore } from 'react';
import { priceWords, SCREEN_COIN } from '@/lib/format';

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
        node; with your own node, the answer stays locked until your wallet pays. Keys are made by the Blitz team for now.
      </p>
      <p className="mt-3 text-sm text-ink-2">
        The kit is not on npm yet. Install it from our repository, in your project&apos;s folder:
      </p>
      <pre tabIndex={0} aria-label="Install commands" className="mt-2 overflow-x-auto rounded-card bg-ink p-4 text-sm leading-6 text-white">
        <code>{INSTALL}</code>
      </pre>
      <pre tabIndex={0} aria-label="Code sample" className="mt-3 overflow-x-auto rounded-card bg-ink p-4 text-sm leading-6 text-white">
        <code>{sample}</code>
      </pre>
      <p className="mt-3 text-sm">
        <a href={KIT_URL} className="font-semibold underline underline-offset-2">Get the kit and the MCP server</a>
      </p>
    </section>
  );
}
