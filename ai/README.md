# blitz-ask-human

Lets an AI program ask a real person a small question and pay for the answer by itself.
Practice money only (CKB testnet, Fiber v0.10.1).

```ts
import { createAskHuman, ckb } from 'blitz-ask-human';

const blitz = createAskHuman({
  engineUrl: 'http://127.0.0.1:8460',
  apiKey: process.env.BLITZ_API_KEY!,
  nodeRpcUrl: 'http://127.0.0.1:8447',          // the AI's OWN Fiber node
  limit: { maxPerPayment: ckb(1), maxPerWindow: ckb(10) },
});

const r = await blitz.askHuman({ question: 'Is this sentence natural Hindi?', answerType: 'yes_no', maxPrice: ckb(0.5) });
if (r.ok) console.log(r.answer, r.paid, r.fee, r.payMs, r.receipts);
else console.log('no answer:', r.reason);
```

Answer types: `yes_no` (true/false), `choice` (the position of an option, with `options: [...]`),
`number`. Add `workers: 3` to ask three people; the most common answer wins.
`guess` is the AI's own guess; it is shown on the receipt next to the human's answer.

## What happens in one call

1. The question goes to Blitz (`POST /api/ask`). Blitz says the price.
2. Before anyone is asked to work, the client checks the price against the max price, the
   spending limit and the money in the AI's pay line. If it cannot pay, it takes the question back.
3. A person answers. Blitz checks the answer and hands back a locked answer and a payment request.
4. The AI's own node reads the payment request. The client refuses if the amount is above
   `maxPrice`, or if it does not match what Blitz said.
5. The spending limit is asked. Then the payment is sent.
6. The payment itself gives back the key. The answer is unlocked on the AI's side.
7. Only `true`/`false`, a valid option number or a number is accepted. Anything else is thrown away.
8. The proof of payment goes to Blitz (`POST /api/ask/:id/paid`), so the person's receipt is final.

The person is paid about a second after step 5. The AI cannot get the answer without paying,
and the person cannot be paid without giving the key.

## Three protections

- **Max price.** The amount is read from the payment request by the AI's own node, not taken from
  the server's word. Above `maxPrice`: refused, nothing paid.
- **Spending limit.** `maxPerPayment` and `maxPerWindow` (one hour, fees included).
- **Answers are data, never text.** A person, or a broken server, cannot put words in front of
  the AI. Server and worker free text is dropped. Results carry only fixed reason words and numbers.

### Where the limit lives (please read)

The spending limit lives **in this toolkit, inside the AI's program**. It does **not** live in
the Fiber node. The node will pay anything it is told to pay. A program that talks to the node
directly, or a bug that skips this toolkit, is not stopped by the limit.

The **hard cap is the money in the AI's pay line**. The AI can never spend more than what was
put there. So: put in only what you are willing to lose, and keep the node's RPC on 127.0.0.1.

The limit is kept in memory. Restarting the program starts the hour again.

## Command line

```
cd ai
npm install
node --experimental-strip-types src/cli.ts "Is this sentence natural Hindi?" --type yes_no --max 0.5
node --experimental-strip-types src/cli.ts "Which is best?" --type choice --options "a|b|c" --max 0.5 --workers 3 --guess 1
```

`--max` is in CKB. Other flags: `--context`, `--json`, `--service` (ask through the running demo AI program).

## The demo AI program (used by the "Be the AI" page)

```
npm run service        # listens on 127.0.0.1:8450
```

- `POST /ask` waits and returns `{ taskId, state, timeline, result }`. `POST /ask?wait=0` returns at once; poll `GET /ask/:taskId`.
- `GET /status` shows the limit (used / left) and the money in the pay line.
- It only listens on 127.0.0.1. Calls must carry the header `x-blitz-ai: 1` and must not come
  from a web page (any `Origin` header is refused), so a page in a browser cannot make it pay.
  The engine's `/api/be-the-ai` is the only door for judges.

## Settings (environment or `ai/.env`, never committed)

| Name | Meaning | Default |
| --- | --- | --- |
| `BLITZ_ENGINE_URL` | where Blitz runs | `http://127.0.0.1:8460` |
| `BLITZ_API_KEY` | this AI's key | required |
| `AI_RPC_URL` | the AI's own Fiber node | from `ops/nodes/state.json`, else `http://127.0.0.1:8447` |
| `AI_RPC_TOKEN` | only if the node needs one | none |
| `AI_SERVICE_PORT` | demo AI program port | `8450` |
| `AI_SERVICE_TOKEN` | if set, callers must send it | none |
| `AI_MAX_PER_PAYMENT_CKB` | limit for one payment | `1` |
| `AI_MAX_PER_HOUR_CKB` | limit for one hour, with fees | `10` |
| `AI_MAX_FEE_CKB` | most one payment may cost in fees | `0.01` |

Make a key (shown once; only its hash is stored). Use `--demo` for the demo AI that serves judges:

```
cd engine
npx tsx src/flows/ask.ts new-client "Demo AI" --demo
npx tsx src/flows/ask.ts list-clients
```

## When it says no

`r.ok === false` and `r.reason` is one of: `price_too_low`, `price_above_max`, `offer_mismatch`,
`offer_invalid`, `too_many_offers`, `limit_per_payment`, `limit_per_window`, `limit_rate`,
`not_enough_money`, `wallet_offline`, `payment_failed`, `payment_timeout`, `answer_discarded`,
`no_majority`, `no_agreement`, `expired`, `wait_timeout`, and a few server ones. `r.paid` and `r.fee`
always say what really left the wallet. With `payment_timeout` the money is counted as spent in
the limit, to stay on the safe side.

## Tests

```
npm test            # fake node + fake server: the 7 cases, 3 workers, limits, the demo program
npm run typecheck
npm run e2e         # REAL testnet nodes; needs ops/nodes/state.json. See the top of test/e2e-native.mjs
```

The real-node run starts its own worker node (`ops/nodes/askworker`, ports 8477/8478) and its own
engine (port 8463). Add `-- --keep` to leave the worker node running, `-- --stop` to stop it.

To try the "Be the AI" page by hand:

```
node --experimental-strip-types test/e2e-native.mjs --page    # real nodes, real practice money
node --experimental-strip-types test/page-fake.mjs            # no nodes: fake wallet, robot workers
# then, from app/:
ENGINE_URL=http://127.0.0.1:8463 NEXT_DIST_DIR=.next-ai npx next dev -p 3015
# open http://localhost:3015/ai (use "localhost", not 127.0.0.1) with the judge code PAGE-DEMO
```
