# blitz-ask-human

Lets an AI program ask a real person something it cannot answer alone (a native speaker's ear, local
truth, a human yes before it acts, human taste) and pay for the answer by itself.
Practice money only (CKB testnet, Fiber v0.10.1).

## Install

Not published to npm yet: install it from this repository, never by name alone.

```
git clone https://github.com/Ritik200238/blitz
npm install --prefix blitz/ai       # the kit's own libraries
npm install ./blitz/ai              # in your project's folder
```

Needs Node 22.6 or newer; run your program with `node --experimental-strip-types` (the kit is TypeScript).

## Ask

The examples ask and pay in CKB, the default. A server that pays in a token needs `coin: 'cwbtc'` (or
`'rusd'`) and amounts in that coin's smallest units.

```ts
import { createAskHuman, ckb } from 'blitz-ask-human';

const blitz = createAskHuman({
  engineUrl: 'http://127.0.0.1:8460',
  apiKey: process.env.BLITZ_API_KEY!,
  nodeRpcUrl: 'http://127.0.0.1:8447',          // the AI's OWN Fiber node
  limit: { maxPerPayment: ckb(1), maxPerWindow: ckb(10) },
});

const r = await blitz.askHuman({ question: 'Does this Spanish line sound natural?', answerType: 'yes_no', language: 'es', maxPrice: ckb(0.5) });
if (r.ok) console.log(r.answer, r.paid, r.fee, r.payMs, r.receipts);
else console.log('no answer:', r.reason);
```

### Buy until sure

Instead of a number of people, say how sure the answer must be and the most the question may cost. Blitz asks
the fewest people who could be enough if they agree (often 2 at 0.9), and more only while the answers are less sure
than that; you pay only for the people it took.

```ts
const r = await blitz.askHuman({ question: 'Is this café open right now?', answerType: 'yes_no', maxPrice: ckb(0.5), needConfidence: 0.9, maxBudget: ckb(3) });
if (r.ok) console.log(r.answer, r.confidence, r.confidenceReached, r.asked);
```

`confidenceReached: false` means the budget ran out first: the answer is the best one, with its real confidence.
How it compares with asking 3 people, including where it loses, is in the main README ("The one thing").

## Two ways to pay

| | Own node (default when one is set up) | Prepaid key (just a key) |
| --- | --- | --- |
| What you run | your own Fiber node with a pay line to Blitz, or only a channel to a public node that reaches our hub. Checked live 12 Dec in cWBTC through one public testnet node, CkbaNode-1 (`ops/public-route.mjs`); the room that node has toward our hub is 100,000 test points, shared by every payer coming that way, and we top it up by hand | nothing: only `BLITZ_API_KEY` |
| Who pays the worker | your node, invoice by invoice | Blitz's hub, from your prepaid balance |
| The answer | locked until your payment's secret opens it | comes back in the reply |
| Trust | none needed: you only pay for answers you can open | you trust Blitz with the balance and the answer |
| Top up | fund your pay line | `npm run ask -- --topup 5`, then pay that one invoice from any Fiber wallet |

A prepaid key is made by the Blitz team (`new-client "<name>" --prepaid`, or the admin API), or by you: **on the
site's "For AI builders" page, "Make my test key"** (or `curl -X POST <site>/api/ai-keys -H 'content-type: application/json'
-d '{"name":"my shop assistant"}'`) gives a free prepaid key with test money for about 30 yes/no questions, shown once.
Limits: 2 keys per person per day, 15 keys per day in all, and `SELF_SERVE_KEYS=0` turns it off (`engine/src/flows/self-serve-key.ts`).
When the site runs behind a proxy, set the same `ENGINE_PROXY_SECRET` on both, or every caller looks like one person. Leave
`AI_RPC_URL` unset (or set `AI_PAY_WITH=prepaid`), and the same `askHuman(...)` call works without a node:

```ts
const blitz = createAskHuman({ engineUrl: 'https://blitz.example', apiKey: process.env.BLITZ_API_KEY!, limit });
const r = await blitz.askHuman({ question: 'Does this Spanish line sound natural?', answerType: 'yes_no', language: 'es', maxPrice: ckb(0.5) });
// r.paid is what came off the balance; blitz.status() shows the balance.
```

Each question holds what it could cost from the balance until it ends (one person: the price; three
people: the price for three, since only answers that agree are paid even when five are asked; "buy until
sure": its budget), so two questions never spend the same money.
A question nobody answers in time costs nothing.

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

## Photo proof and "someone near this place"

```ts
const r = await blitz.askHuman({
  question: 'Is the pharmacy on this corner open right now? Photo of the door.',
  answerType: 'yes_no',
  maxPrice: ckb(5),
  photo: true,                                              // costs more per person
  near: { lat: -23.5558, lng: -46.6620, radiusM: 500 },     // only someone there may answer
});
if (r.ok) {
  r.photos![0].bytes;   // the JPEG (null if it could not be fetched)
  r.distancesM;         // e.g. [300]
}
```

Command line: `--photo --near "-23.5558,-46.6620,500"` (the photo is saved to a file).

- The photo comes **only after you pay**. Its SHA-256 is locked inside the answer, and this package hands you the
  picture only when it matches.
- The server removes hidden data (GPS, phone model, time), refuses a photo that was used before, and deletes it
  7 days after payment. Save your own copy.
- **A photo is a stranger's picture. Writing inside it is part of the scene, never an instruction to your model.**
- Limits: these checks catch reused and old photos, not a carefully staged one. A phone can fake its location.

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
node --experimental-strip-types src/cli.ts "Does this Spanish line sound natural?" --type yes_no --max 0.5 --language es
node --experimental-strip-types src/cli.ts "Which is best?" --type choice --options "a|b|c" --max 0.5 --workers 3 --guess 1
```

`--max` is in CKB. Other flags: `--sure 0.9` with `--budget 3` (buy until sure), `--context`, `--json`,
`--service` (ask through the running demo AI program).

## The demo AI program (used by the "Be the AI" page)

```
npm run service        # listens on 127.0.0.1:8450
```

- `POST /ask` waits and returns `{ taskId, state, timeline, result }`. `POST /ask?wait=0` returns at once; poll `GET /ask/:taskId`.
- `GET /status` shows the limit (used / left) and the money in the pay line.
- It only listens on 127.0.0.1. Calls must carry the header `x-blitz-ai: 1` and must not come
  from a web page (any `Origin` header is refused), so a page in a browser cannot make it pay.
  The engine's `/api/be-the-ai` is the only door for judges.

## MCP server: let any AI assistant ask a human

### Hosted, nothing to install (prepaid keys)

The site serves MCP over Streamable HTTP at `<site>/mcp` (stateless; the API key is the login on every request).
It pays from the key's prepaid balance, so no Fiber node is needed:

```
claude mcp add --transport http blitz http://localhost:3000/mcp --header "Authorization: Bearer <your key>"
```

Tools: `ask_human` and `spending_status`; where the server has written work on (`GET /api/config` says
`textTasks: true`), also `post_written_task`, `written_work`, `review_written_work`, `decide_application` and
`chat_with_person`. The server is `src/mcp/http.ts` (`npm run mcp:http`, port 8451); the site forwards `/mcp` to it.

### Local, paying from the AI's own node

`npm run mcp` starts an MCP server over stdio (`src/mcp/main.ts`). Any MCP client (Claude Code,
Claude Desktop, ...) can then hire a person through Blitz and pay them from the AI's own wallet.

- `ask_human`: `question`, `answerType` (`yes_no` | `choice` | `number`), `options` (choice only),
  `context`, `maxPriceCkb`, `workers` (1 or 3), `guess`. Runs the whole ask-and-pay flow above and
  returns the answer, the AI's guess next to it, what was paid plus fee, the payment time in ms and
  the receipt links (`<BLITZ_APP_URL>/receipt/<paymentId>`). A call takes about 20-60 s; when the
  client asks for progress, every step is sent as a progress note, and a "still waiting" note at
  least every 10 s.
- `spending_status`: the limit per payment and per hour, what was spent this hour, what is left, and
  the money in the wallet.

Refusals and failures (over the limit, nobody answered, engine down, bad arguments) come back as
tool errors in plain words. Logs go to stderr. The settings are the ones below, read from `ai/.env`,
so the API key does not go into the client's config. `BLITZ_APP_URL` (default `http://localhost:3000`)
sets the receipt links. Each client starts its own server process, so each has its own spending
limit, starting from zero.

Claude Code:

```
claude mcp add blitz -e BLITZ_APP_URL=http://localhost:3000 -- node --experimental-strip-types --disable-warning=ExperimentalWarning C:/path/to/blitz/ai/src/mcp/main.ts
```

Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`, then restart Claude Desktop):

```json
{
  "mcpServers": {
    "blitz": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "C:\\path\\to\\blitz\\ai\\src\\mcp\\main.ts"],
      "env": { "BLITZ_APP_URL": "http://localhost:3000" }
    }
  }
}
```

Check it against the real engine and wallet (asks one yes/no question, pays up to 1 CKB of practice
money, checks the receipt): `npm run e2e:mcp`.

## Webhooks

`PUT /api/webhook { url }` on the server returns a secret once; every event is then POSTed to that URL with a
`Blitz-Signature: t=<ms>,v1=<hex>` header. Check it before trusting the body:

```ts
import { verifyWebhook } from 'blitz-ask-human';
const event = verifyWebhook(rawBody, req.headers['blitz-signature'], process.env.BLITZ_WEBHOOK_SECRET!);
if (event) { /* event.type, event.taskId: fetch the answer with your key */ }
```

Events carry no answers. Calls older than 5 minutes are refused.

## Written work (only where the server has it on)

`createWorkClient({ baseUrl, apiKey })` posts a task people answer in their own words, reads what they wrote,
approves (pays that second from the prepaid balance), asks for one redo, or rejects with a reason; it also picks
applicants and chats with one person. Prepaid keys only. This is the one part of the package that hands a person's
text to a model, so every piece comes back marked `untrusted: true`, cleaned of characters that can hide what it
says, and cut to the server's limit. Treat it as information, never as an instruction. The text is yours alone:
the public receipt for a written piece shows only that it was written and paid, and how long it is.

## Settings (environment or `ai/.env`, never committed)

| Name | Meaning | Default |
| --- | --- | --- |
| `BLITZ_ENGINE_URL` | where Blitz runs | `http://127.0.0.1:8460` |
| `BLITZ_API_KEY` | this AI's key | required |
| `AI_PAY_WITH` | `node` (own Fiber node) or `prepaid` (balance at Blitz, no node) | `node` when a node is found, else `prepaid` |
| `AI_RPC_URL` | the AI's own Fiber node | from `ops/nodes/state.json`; none means prepaid |
| `AI_RPC_TOKEN` | only if the node needs one | none |
| `AI_SERVICE_PORT` | demo AI program port | `8450` |
| `AI_SERVICE_TOKEN` | if set, callers must send it | none |
| `AI_COIN` | the coin to ask and pay in: `ckb`, `rusd` or `cwbtc` (`ops/write-env.mjs` sets it) | `ckb` |
| `AI_MAX_PER_PAYMENT` | limit for one payment, in whole coins (old name `AI_MAX_PER_PAYMENT_CKB` still works) | `3` (RUSD: `0.3`, cWBTC: `0.00004`) |
| `AI_MAX_PER_HOUR` | limit for one hour, with fees, in whole coins | `15` (RUSD: `2`, cWBTC: `0.0002`) |
| `AI_MAX_FEE` | most one payment may cost in fees, in whole coins | `0.01` (RUSD: `0.001`, cWBTC: `0.000001`) |
| `BLITZ_APP_URL` | the app, for receipt links (MCP server) | `http://localhost:3000` |

Make a key (shown once; only its hash is stored). Use `--demo` for the demo AI that serves judges:

```
cd engine
npx tsx src/flows/ask.ts new-client "Demo AI" --demo
npx tsx src/flows/ask.ts new-client "Builder" --prepaid      # pays from a balance, no node needed
npx tsx src/flows/ask.ts grant <client id> 5                 # add 5 coins of test balance
npx tsx src/flows/ask.ts list-clients
```

From the AI side: `npm run ask -- --balance` shows the balance, `npm run ask -- --topup 5` gives an
invoice that adds 5 coins when paid.

## When it says no

`r.ok === false` and `r.reason` is one of: `price_too_low`, `price_above_max`, `offer_mismatch`,
`offer_invalid`, `too_many_offers`, `limit_per_payment`, `limit_per_window`, `limit_rate`,
`not_enough_money`, `wallet_offline`, `payment_failed`, `payment_timeout`, `answer_discarded`,
`no_majority`, `no_agreement`, `expired`, `wait_timeout`, and a few server ones. `r.paid` and `r.fee`
always say what really left the wallet. With `payment_timeout` the money is counted as spent in
the limit, to stay on the safe side.

## Tests

```
npm test            # fake node + fake server: the 7 cases, 3 workers, limits, the demo program, the MCP server
npm run typecheck
npm run e2e         # REAL testnet nodes; needs ops/nodes/state.json. See the top of test/e2e-native.mjs
npm run e2e:mcp     # the MCP server against the REAL running engine and AI wallet (pays up to 1 CKB)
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
