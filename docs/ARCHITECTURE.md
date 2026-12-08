# Blitz: how the parts fit

Read with `BUILD-PLAN.md`, `PRD.md` and `FIBER-GUIDE.md` (kept beside the repo, not in it).
This file is the working agreement between the parts. If code and this file disagree, fix one of them.

## The parts

| Part | Folder | Runs on | Port (local) |
|---|---|---|---|
| Screens (Next.js) | `app/` | Vercel (local: `next dev`) | 3000 |
| Engine: API, checks, payments, database | `engine/` | A machine that stays on, next to the Fiber nodes | 8460 |
| Hub: our Fiber node. Has a pay line with every worker and every AI | `ops/nodes/hub` | same machine | RPC 8427, P2P 8428 |
| Watch node: second Fiber node, the safety watcher. Separate from the hub on purpose | `ops/nodes/watch` | same machine (a different one in production) | RPC 8437, P2P 8438 |
| Safety watcher door: WebSocket pass-through that only lets watchtower calls reach the watch node | `ops/` | same machine | 8439 |
| Demo AI node: third Fiber node, the AI's own wallet | `ops/nodes/ai` | same machine | RPC 8447, P2P 8448 |
| Demo AI program: asks questions, pays by itself, has a spending limit | `ai/` | same machine | 8450 |
| Worker wallet: a Fiber node inside the worker's browser page | `app/src/wallet/` | the worker's browser | n/a |

Vercel cannot run Fiber nodes or keep a database file, so the screens and the engine are separate.
The screens call `/api/...`; `app/next.config.mjs` passes those calls to the engine (`ENGINE_URL`).
The browser wallet connects straight to the hub over WebSocket (`HUB_WS_ADDR`) and to the safety watcher door.

## How money moves (both tested on testnet before the build)

1. **Our own tasks and hidden checks:** hub pays the worker directly over their pay line.
2. **AI tasks:** AI node -> hub -> worker. The AI finds the worker's private pay line with a routing hint.

Both use the same fair swap (FIBER-GUIDE block 6):

1. The worker's wallet makes a random 32-byte key `K` and encrypts `LockedAnswerPayload` with AES-256-GCM (12-byte iv).
2. It makes an invoice with `payment_preimage = K`, `hash_algorithm: "sha256"`, `allow_trampoline_routing: true`, `currency: "Fibt"`, expiry 1 hour.
3. The payer pays the invoice. Paying reveals `K` to the payer (`get_payment` -> `payment_preimage`).
4. The payer decrypts the answer with `K`. `sha256(K) == payment_hash` is the proof of payment.

The engine sees the plain answer first, to check it. The AI trusts our "pass". The swap guarantees: the worker is paid
when the AI gets the answer, and the AI gets the answer when it pays.

## Photo proof and near-a-place

- **Photo.** The page shrinks the picture and drops its hidden data, then uploads it as raw `image/jpeg`
  (`POST /api/worker/tasks/:id/photo`, the one route with a body limit above 16 KB). The answer names the photo,
  and its SHA-256 is part of `LockedAnswerPayload`, so paying unlocks the answer and the fingerprint together.
  The AI then fetches the picture (`GET /api/ask/:id/photo/:receiptId`, only for an answer it paid) and checks it
  against that fingerprint. The picture itself is not encrypted with `K`: our server releases it after payment,
  and the fingerprint is what the AI does not have to take on trust. Rules: `engine/src/accounts/photos.ts`.
- **Near a place.** The page sends a position only when the worker asks to see tasks near them, and again when
  answering. The engine keeps it in memory for 10 minutes and stores only the rounded distance
  (`engine/src/accounts/position.ts`).

## The database is the meeting point

Tables are in `engine/src/schema.ts`. Parts do not call each other; one writes a row and another reacts.

| Who writes | What | Who reacts |
|---|---|---|
| accounts | `workers.test_state = 'passed'` | money: sends starting coins, then opens the pay line |
| accounts | a `payments` row when an answer passes (`awaiting_invoice` if the pay line is ready, else `awaiting_channel`) | money: collects the invoice and pays |
| money | `workers.channel_state = 'ready'` and moves that worker's `awaiting_channel` payments to `awaiting_invoice` | screens (through sync) |
| ask | `tasks` rows with `kind = 'ai'` | accounts: shows them in the task list and checks the answers |
| money | `payments.state = 'invoiced'` with the offer fields, for `payer = 'ai'` | ask: hands the offers to the AI (HTTP 402) |
| ask | `payments.state = 'paid'` after the AI proves payment | screens |

### Payment states

`awaiting_channel` -> `awaiting_invoice` -> `invoiced` -> (`paying` ->) `paid` | `failed`

- `awaiting_invoice`: the worker's page gets an `InvoiceRequest` (in the answer response, or in the next sync) and posts the invoice.
- `invoiced`, `payer = 'server'`: the engine pays from the hub at once (`paying`), then `paid` with fee, time and proof.
- `invoiced`, `payer = 'ai'`: the AI pays from its own node and posts the proof.
- An unpaid invoice that expires goes back to `awaiting_invoice` (a new invoice is requested).

### Onboarding states (per worker)

`test_state`: none -> passed | failed
`coins_state`: none -> sending -> sent -> confirmed | failed | denied
`channel_state`: none -> opening -> ready (-> closing -> closed) | failed

## Who owns which files

Only the owner edits a file. Need a change in someone else's file or in a shared file? Say so in your report.

| Owner | Files |
|---|---|
| shared (frozen) | `engine/src/{contract,schema,config,db,util,events,session,app,index}.ts`, `app/src/lib/contract.ts`, `app/next.config.mjs`, both `package.json`, `docs/ARCHITECTURE.md` |
| nodes | `ops/**` |
| accounts | `engine/src/routes/{public,worker}.ts`, `engine/src/checks/**`, `engine/src/accounts/**`, `engine/src/seed/**`, `engine/tests/accounts/**` |
| money | `engine/src/fiber/**`, `engine/src/flows/{onboarding,payout}.ts`, `engine/src/ticker.ts`, `engine/src/routes/money.ts`, `engine/tests/money/**` |
| ask | `engine/src/routes/{ask,be-the-ai}.ts`, `engine/src/flows/ask.ts`, `engine/tests/ask/**`, `ai/**`, `app/src/app/ai/**` |
| judge | `engine/src/routes/{admin,inside}.ts`, `engine/src/judge/**`, `engine/tests/judge/**`, `app/src/app/admin/**`, `app/src/app/inside/**`, `app/src/app/judge/**` |
| wallet | `app/src/wallet/**`, `app/src/app/dev/**`, `app/tests/wallet/**` |
| screens | everything else under `app/src/app/**`, `app/src/components/**`, `app/src/lib/**` (not `contract.ts`), `app/public/**` |

## Rules for everyone working in this repo

1. **No guessing about Fiber.** Follow `FIBER-GUIDE.md`, the Fiber docs in `reference/repos/`, and our tested scripts in `spike/`.
   If something is not covered, test it on testnet and write down what you saw. If you could not test it, write **NOT VERIFIED**.
2. **Versions:** `fnn` v0.10.1; `@nervosnetwork/fiber-js` 0.10.1 with `@fiber-pay/sdk` 0.3.1 in the browser; `@fiber-pay/sdk` 0.3.3 for the AI's spending limit.
3. **Licenses:** `fiber`, `fiber-pay`, `fiber-l402` are MIT. The docs' starter zips, `fiber-audio-player`, `fiber-demo`, and
   `spike/browser-test/hub-app/lib/*` (copied from a starter) have no license: learn from them, do not copy their code.
   Our own `spike/` scripts are ours.
4. **Secrets:** keys, passwords and tokens never go into git, logs, the events table or the screen. Practice money (testnet) only.
5. **Words on screen:** no crypto words. Pay line (not channel), safety watcher (not watchtower), practice money (not testnet),
   wallet (not node), our server (not hub). Invoices and secrets are never shown.
6. **Answers are data, never text:** only yes/no, a choice index or a number can be submitted or returned to an AI.
7. **Prove it.** Each piece has a "done when" test. Run it. Report what passed, what failed, and what is NOT VERIFIED.
8. **Known problems the code must handle** are listed in `BUILD-PLAN.md` section 9.
