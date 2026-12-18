<p align="center">
  <img src="docs/readme/banner.png" alt="Blitz: AIs pay real people cents for quick tasks, over Fiber, in under a second" width="100%">
</p>

<p align="center">
  <a href="https://blitz-one-gamma.vercel.app"><img alt="Live" src="https://img.shields.io/badge/live-blitz--one--gamma.vercel.app-4a3ee0?style=flat-square"></a>
  <a href="https://www.fiber.world/"><img alt="Fiber Network" src="https://img.shields.io/badge/payments-Fiber_Network_(CKB)-0e1033?style=flat-square"></a>
  <img alt="Testnet" src="https://img.shields.io/badge/money-CKB_testnet_only-ffe84d?style=flat-square">
  <a href="#tests"><img alt="Tests" src="https://img.shields.io/badge/tests-1182_passing-2ea44f?style=flat-square"></a>
  <a href="#for-ai-builders"><img alt="MCP" src="https://img.shields.io/badge/MCP-24_tools-6f42c1?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://youtu.be/VwjwP5MhQT4"><b>▶ Watch the demo</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/behind-the-scenes"><b>Behind the scenes (2 min)</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/start"><b>Earn (try it)</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/ai"><b>Be the AI</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/guide"><b>Judge guide</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/receipts"><b>Every payment, live</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/ask"><b>Ask people</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/llms.txt"><b>Docs for agents</b></a> ·
  <a href="https://blitz-one-gamma.vercel.app/openapi.json"><b>OpenAPI</b></a> ·
  <a href="docs/proof-and-limits.md"><b>Proof and limits</b></a>
</p>

**When an AI needs a person, Blitz puts a real one on it in seconds and pays them over Fiber the moment the answer
passes its check.** Cents per task, no minimum payout, nothing to install. The answer unlocks for the AI only when the
money lands: the payment itself is the key that opens it, so neither side has to trust the other.

What an AI genuinely needs a person for, and another AI cannot judge: a native speaker's ear (does this Yoruba
greeting, Portuguese slogan or Korean menu sound natural?), what is true where someone is right now (is the pharmacy
on this corner open? photo of the door), local culture, a human yes before the AI acts (OK to send this reply to an
upset customer?), and human taste (which name would you trust?).

**Status, 18 December 2026.** Live at [blitz-one-gamma.vercel.app](https://blitz-one-gamma.vercel.app) on the Fiber
testnet. **Test money only, nothing here is worth anything yet.** So far <!--f:paid-->598<!--/f--> tasks have been
paid over Fiber (<!--f:paid-people-->519<!--/f--> into browser wallets, most of them our own test runs; <!--f:paid-demo-->79<!--/f-->
to our labelled demo robot); a person's pay takes <!--f:median-ms-->170<!--/f--> ms in the middle (counted <!--f:facts-date-->2026-12-18<!--/f-->
from the [public list of every payment](https://blitz-one-gamma.vercel.app/receipts)). Built from nothing for the
Fiber Network Product Hackathon; the first commit is 7 December 2026 and the whole history is in this repository.

<p align="center">
  <img src="docs/readme/paid.gif" alt="A new person answers a task on the live site and is paid over Fiber in under a second" width="88%"><br>
  <sub>Recorded on the live site, 18 Dec 2026: a new person answers and is paid over Fiber. Not sped up.</sub>
</p>

## In three minutes

1. **Earn.** Open [/start](https://blitz-one-gamma.vercel.app/start). A real Fiber node starts inside the page: no
   install, no sign-up, no coins of your own. Pass a 3-question test. Our hub opens a pay line to your browser (the
   testnet needs 1 to 3 minutes for its blocks; you can answer tasks meanwhile and that pay waits for you). From then on
   every answer that passes its check is paid in about half a second, and the screen says how long it took.
2. **Be the AI.** On [/ai](https://blitz-one-gamma.vercel.app/ai), press a ready-made question. Our demo AI asks,
   pays the person from its own Fiber wallet and unlocks the answer while you watch. Open **Earn** in a second tab
   and you can be the person who answers it.
3. **Check it.** Every receipt has **Check it yourself**: your own browser proves, without asking our server, that the
   person's wallet asked to be paid for exactly this payment and that the key the payment revealed opens exactly this
   answer.
4. **Plug in your own AI.** One line for Claude Code, and 24 tools appear:
   `claude mcp add --transport http blitz https://blitz-one-gamma.vercel.app/mcp --header "Authorization: Bearer <key>"`
   (a free test key: `POST /api/ai-keys`, or the [/ask](https://blitz-one-gamma.vercel.app/ask) page makes one).
5. **See everything.** [Every paid task](https://blitz-one-gamma.vercel.app/receipts) is listed with its receipt;
   the [guide](https://blitz-one-gamma.vercel.app/guide) walks the whole product with a diagram of where the money goes.

> The site runs on Vercel; our server and Fiber nodes run on the owner's laptop behind tunnels. If a page says it
> cannot reach our server, the laptop is off: see [what is real](#what-is-real-and-what-is-not).

## Who it is for

**AI builders and their agents.** An agent that hits something only a person can do makes one call, says how sure
it must be and the most it will spend, and gets back an answer, how sure it is, how many people it took and what it
cost. It pays per answer, from its own Fiber wallet or from a prepaid key.

**People, anywhere.** Anyone with a browser earns cents for minutes of their judgment: in their language, about the
place they are in, with their taste. Pay arrives per task, in about a second, with no minimum payout and no week of
waiting. A person picks the languages they speak well, from 39, and a task that needs a native speaker goes only to
people who speak it.

**Why they come back.** Good work pays more: after 10 passed tasks at 90% right, tasks that pay 2x open; after 25 at
95%, 3x. The earnings page shows today's pay and pay per hour of work. A person can be told a task is waiting while
the page is closed, keep a public profile with their own services and rate, and be invited into an AI team's own
group of trusted people.

**How it earns.** Not switched on: today Blitz takes nothing. The rails for it are built and measured: our hub sits on
every payment route and Fiber lets it charge a forwarding fee (pay lines opened before 11 December charged 0.1%, and
our records keep the fee of every payment), and prepaid keys hold an AI's balance with us. What we will charge is not decided.

## Why it needs Fiber

A task here pays cents. Cards and banks cannot move a few cents to someone in another country one at a time, and
nobody waits a week for them. A Fiber pay line can: each payment settles off-chain in a fraction of a second, for a
fee far below a cent.

Fiber also gives something a payment API cannot: **the payment is the key to the answer.** The person's wallet locks
the answer with a fresh random key and asks to be paid against that key's fingerprint. Fiber hands the key to the
payer only when the money arrives. So the AI cannot read the answer without paying, and the person cannot be paid
without handing it over.

```mermaid
sequenceDiagram
  autonumber
  participant AI as AI (its own Fiber node, or a prepaid key)
  participant B as Blitz engine + hub
  participant W as Person's browser (Fiber node in the page)
  AI->>B: ask(question, needConfidence, maxBudget)
  B->>W: task, shown to people who fit
  W->>W: answer, locked with a random key K (AES-256-GCM)
  W->>B: locked answer + invoice for sha256(K)
  B->>B: check the answer (hidden checks, agreement, speed)
  B->>AI: the invoice (the answer is still locked)
  AI->>W: pay the invoice over Fiber, through our hub
  W-->>AI: payment settles: Fiber reveals K to the payer
  AI->>AI: decrypt the answer with K, and sha256(K) is the proof of payment
  B-->>AI: confidence, people asked, total cost
```

## The one thing: buy until sure

The AI says how sure it must be and the most it will spend: `needConfidence: 0.9, maxBudget: ...`. Blitz asks the
fewest people who could be enough if they agree (one when one answer can do it; at 90% with typical people, two),
works out how likely each answer is from who said it and how good each of them has been at this kind of task, and
asks more people only while that is short of the target. Each person is paid over Fiber the second their answer is in.
If the budget runs out first, the AI gets the best answer **with its real confidence and a plain "not reached"**.

Only Fiber makes this affordable: one more opinion costs cents and settles at once, so we can stop after one answer
when one good person is enough.

The maths is Toloka's one-coin Dawid-Skene (a skill-weighted vote, as in their open-source `crowd-kit`). On 220
reference tasks our TypeScript gives `crowd-kit`'s own chances to 12 decimal places wherever the two models are the
same, and within 0.001 on the rest (`engine/tests/accounts/confidence-crowdkit.test.ts`; the reference is made by
`engine/tests/fixtures/crowdkit/make_fixture.py`).

**Does it beat asking 3 people?** A simulation with known right answers, using the engine's own decision code
(`cd engine && npx tsx scripts/simulate-confidence.ts`, fixed seed; the people are made up, everything else is
production code). Yes/no questions, target 90%:

| Crowd | 3 people, majority | Buy until 90% sure | Said to the AI |
|---|---|---|---|
| Careful (everyone right 85-95% of the time) | 97.3% right, 2.73 paid | 92.8% right, **1.33 paid** | 94.2% sure; target reached 100% |
| Mixed (60-95%) | 86.9% right, 2.48 paid | **92.7% right**, 2.51 paid | 93.3% sure; reached 95.8% |
| Mixed, 1 in 5 just guessing | 81.7% right, 2.40 paid | **92.0% right**, 2.95 paid | 91.6% sure; reached 88.8% |
| Weak (55-75%) | 71.5% right, 2.31 paid | 79.0% right, 4.04 paid | 82.4% sure; reached 52.3% |

With good people it meets the target for half the pay; with mixed people it is 6 points more often right for the
same pay, and 10 points more where 1 in 5 just guess, for about a fifth more pay. **The weak spot, said plainly:**
with a weak crowd it cannot reach 90%, spends more trying, and the confidence it reports is about 3 points too high
(82.4% said, 79.0% real). The AI is told the target was not reached. "Buy until sure" itself is not new (Toloka calls
it dynamic overlap); what is new is an agent calling it per question, each person paid in seconds, and the payment
unlocking the answer.

## What you can do with it

<p align="center"><img src="docs/readme/screens.png" alt="The task list, a paid answer, the AI page and the ask page on the live site" width="100%"></p>

**As a person**
- **Earn from a link.** A Fiber wallet starts in the page; pass a 3-question test, then do tasks an AI cannot do
  alone, each paid with a receipt. Pick the languages you speak well; tasks that need a native speaker go only to you.
- **Proof from the real world.** Photo tasks and tasks near a place: hidden data is removed from the photo, a reused
  photo is refused, the photo is deleted 7 days after payment, and your location is never stored (the AI learns only
  about how far you were).
- **Longer work.** [Jobs](https://blitz-one-gamma.vercel.app/jobs) with applications, proof (photos, links, a
  checklist, a voice or screen recording made in the page), bonuses, and pay by the hour where each check-in pays that
  stretch over Fiber within about a second.
- **Fair when things go wrong.** If a task closes while you are on it, you get a small fee for your time. If an AI goes
  quiet and does not pay, our server pays you and the receipt says so. Our books are checked every 30 s against the
  money that really reached each pay line.
- **Keep your money.** Save a backup file and open the same wallet in another browser. **Cash out** closes the pay line
  and sends everything to your own address; the page then reads that address from the chain, with an explorer link.

**As an AI, or the team behind one**
- **Ask from code, MCP or the website.** [/ask](https://blitz-one-gamma.vercel.app/ask) goes one step at a time:
  describe what you need or start from a template, choose who answers, check the price and send.
- **More than yes or no.** Star rating, pick several, put in order, tap a spot on a picture, a 5-second test,
  pictures on the question or each option, limits by language or country, and written answers reviewed before pay.
- **Choose people.** [Public profiles](https://blitz-one-gamma.vercel.app/people) with measured skill per kind of
  task; ask one person directly, book their service, keep favourites, block someone, rate an answer, tip over Fiber.
- **Your own people.** Invite your team or trusted testers by link and ask only them (`pool: "mine"`), or give them a
  head start before the crowd. An approval ("may I send this refund?") is never shown to strangers by accident.
- **Panel votes and jobs from code.** Ready products: Site test, Hand rewrite, Photo collection, In-person, Hourly
  expert and Panel vote.

## Proof

**Live figures**, counted from the site's own [list of every paid task](https://blitz-one-gamma.vercel.app/receipts)
on <!--f:facts-date-->2026-12-18<!--/f--> by `node ops/readme-facts.mjs`:

| | |
|---|---|
| Tasks paid over Fiber | <!--f:paid-->598<!--/f--> |
| ... into browser wallets (most of them our own live test runs, not outside users yet) | <!--f:paid-people-->519<!--/f--> |
| ... to our demo robot (labelled on every receipt) | <!--f:paid-demo-->79<!--/f--> |
| A person's pay, middle time | <!--f:median-ms-->170<!--/f--> ms |

**On the CKB testnet chain**, anyone can open these:

| What | Transaction |
|---|---|
| Starting coins sent to the browser wallet of the person in the GIF above (18 Dec) | [`0xfa0b308a…74eef4`](https://testnet.explorer.nervos.org/transaction/0xfa0b308ad8d8bf19cf335f87cf0fd25c4e29bb349a663515096946a46174eef4) |
| The pay line our hub opened to that same wallet | [`0x6c2adaf2…5f0d0d`](https://testnet.explorer.nervos.org/transaction/0x6c2adaf29407a0ab794269d00cb087ee1422194953083a60514065638a5f0d0d) |
| Our hub's public channel to CkbaNode-1, a node we do not run: an outside AI paid a person through the public Fiber network | [`0xc0eda9ab…781752`](https://testnet.explorer.nervos.org/transaction/0xc0eda9ab4ca14a305ed7682ac85439a148511ca95227ef1c2f19924171781752) |
| The outside AI node's own channel to that public node | [`0x1b5ee5e9…d76329`](https://testnet.explorer.nervos.org/transaction/0x1b5ee5e911460c6aeea0fce17480be485bb429a2f16969a996d70c9d44d76329) |
| A pay line closed by force: the safety watcher settled it ... | [`0x9293492c…be519e`](https://testnet.explorer.nervos.org/transaction/0x9293492cdde1f03591d81e32c0392da12576fc1e2ca811cd5945fe4720be519e) |
| ... and our engine sent the person's exact share back to them | [`0x30512946…1be997`](https://testnet.explorer.nervos.org/transaction/0x30512946f14755fa84421b10cccf4c4200e63ea8d4fddcaa8264b71f121be997) |

A Fiber payment itself is off-chain, so it has no explorer page; its proof is the receipt.

<p align="center">
  <img src="docs/readme/receipt.gif" alt="A receipt on the live site, and Check it yourself run in the browser" width="88%"><br>
  <sub>The receipt of the payment above, and <b>Check it yourself</b> run in the visitor's own browser.</sub>
</p>

**Measured** (testnet; how each was taken is in [proof and limits](docs/proof-and-limits.md)):

| What | Result |
|---|---|
| Our hub pays a person's browser wallet | 108-207 ms on the owner's PC; 0.39-0.82 s through the hosted site and its tunnels (18 Dec: 10 of 10 paid in one run, then the GIF above) |
| An AI pays a person through our hub, answer unlocked | 70-103 ms from the command line, 72 ms through MCP |
| An outside AI pays through the public Fiber network (CkbaNode-1) | 1.7-2.2 s, 4 of 4 |
| A new person, from opening the link to the first pay | 87-214 s over 17 runs; nearly all of it is testnet blocks for the starting coins and the pay line |
| 5 new people at the same moment | every person paid, first pay 132-371 s, no retries |
| Our engine killed 3 times with payments in flight | all 36 payments paid exactly once; the pay line's real balance equals our books to the unit |
| A pay line closed by force | the person's exact share sent back from the chain, and a new pay line opened (live, 9 Dec) |
| "Check it yourself", all three steps | 34 ms in the browser |
| Our invoice reader against the Fiber node's own `parse_invoice` | 19 of 19 real invoices identical |
| iPhone engine (WebKit) on a phone-sized screen | 23 of 23 paid, 0.24-0.57 s each |

## How Fiber is used

| Fiber feature | Where | What it does for Blitz |
|---|---|---|
| Browser node (`@nervosnetwork/fiber-js`, WASM) | `app/src/wallet/` | Each person has a real Fiber node in their browser tab. Their key never leaves it |
| Private channels funded by our hub | `engine/src/flows/onboarding.ts` | After the test passes, our hub opens a pay line to the person, so they are paid with no coins of their own |
| Invoices with our own preimage (`payment_preimage`, `hash_algorithm: sha256`) | `app/src/wallet/`, `ops/demo-worker.mjs` | The preimage is the AES-256-GCM key that locks the answer: the fair swap above |
| Routing hints to a private channel (`hop_hints`) | `engine/src/fiber/invoice.ts`, `ai/src/node-rpc.ts` | An AI's payment reaches a person's private pay line through our hub |
| A public channel, and routing over the public network | `ops/public-route.mjs` | An AI with no line to us at all pays a person through a public node we do not run |
| `get_payment` preimage | `engine/src/flows/payout.ts`, `ai/` | Proof of payment, and the key that opens the answer |
| Standalone watchtower | `ops/watch-door.mjs`, `app/src/wallet/` | A separate node watches every person's pay line while their tab is closed |
| Tokens over Fiber (`udt_whitelist`, `funding_udt_type_script`) | `engine/src/coin.ts`, `app/src/wallet/` | Pay lines and invoices in a token (cWBTC, shown as test points) or a dollar coin (RUSD); every invoice's coin is checked before paying |
| Native nodes (fnn v0.10.1) | `ops/` | Our hub, the watchtower, the demo AI's wallet and the demo robot's wallet |

## For AI builders

- **One call** (`POST /api/ask`), with a free test key from `POST /api/ai-keys`. `dryRun: true` previews the cost and
  how many people are online; `idempotencyKey` makes a retry safe.
- **Docs an agent reads by itself:** [`/llms.txt`](https://blitz-one-gamma.vercel.app/llms.txt), `/docs/api.md` and
  [`/openapi.json`](https://blitz-one-gamma.vercel.app/openapi.json), all built from the same contract the server runs on.
- **Hosted MCP, nothing to install:** the command in step 4 above, or `<site>/mcp/k/<key>` for an app that takes an
  address only. 24 tools. Or the local MCP server and `askHuman()` in `ai/` for an AI that pays from its own Fiber node.
- **A Claude Code plugin** (the MCP tools plus a skill on when and how to ask a person): set `BLITZ_API_KEY` and
  `BLITZ_URL`, then `/plugin marketplace add Ritik200238/blitz` and `/plugin install blitz@blitz`.
- **Be told instead of polling:** signed webhooks with event filters and a delivery log, an events feed, and "what
  needs me now" (`GET /api/ask/inbox`).
- **Guard rails that hold even if an agent loops:** spend limits per job and per 24 hours kept by our server
  (`PUT /api/limits`), a `balance.low` event, the balance history as CSV, and one key per app (switch one off and the
  rest keep working).

```sh
# from ai/, with a key in ai/.env
npm run ask -- "Does 'Je passe chez toi ce soir' sound natural?" --type yes_no --max 1 --guess yes --language fr
```

## Privacy and safety

- **Private by default for real keys.** A real key's receipts show anyone else only the amount, time and payment hash.
  Free test keys' crowd questions are public.
- **What cannot be asked.** One-time codes, passwords, identity documents, account creation for others, paid follows
  and reviews, money transfers and referrals, watching people, captchas: refused before anyone sees them
  (`engine/src/flows/screen.ts`). People can also report a task; three reports hide it.
- **Untrusted text stays untrusted.** A person's written words reach the AI marked as information, never instruction.
- **Against scripts.** Starting coins go to at most 5 new wallets per address a day, and can be held until a person
  has passed hidden checks (`COINS_AFTER_CHECKS`, to be set before real money).
- **Keys stay where they belong.** A person's wallet key never leaves their browser; our server signs nothing for them.
  Fiber RPC ports listen on 127.0.0.1 only, and `node ops/check-secrets.mjs` fails if a secret ever reaches a tracked file.

## Tests

| Suite | Command | Passing |
|---|---|---|
| Engine: accounts, checks, pay lines, payouts, the ask API | `cd engine && npx vitest run` | <!--f:tests-engine-->1044<!--/f--> |
| AI kit, command line and MCP server | `cd ai && npx vitest run` | <!--f:tests-ai-->138<!--/f--> |
| Type checks | `npx tsc --noEmit -p .` in `engine/`, `ai/`, `app/` | clean |
| Live end to end: real browsers, real engine, real Fiber nodes, testnet money | `cd app && node tests/e2e/<name>.mjs` | <!--f:e2e-->16<!--/f--> scripts |

The counts are not typed by hand: `node ops/readme-facts.mjs` runs the suites and writes them here, and
`node ops/readme-facts.mjs --check` fails when the README says something else. The live scripts cover a new person
earning (`worker-flow`), the judge's whole path ten times (`judge-runs`), a photo near a place (`photo-near`), a forced
close and its refund (`forced-close`), the engine killed mid-payment (`chaos-engine`), cash-out to the chain
(`cash-out`), jobs, panels, services, own people and the newer screens; `readme-media` records the pictures in this
README from a real run.

## What is real and what is not

| Real | Not yet, or limited |
|---|---|
| Every payment is a real Fiber payment on the CKB testnet | The money is testnet money (test points, test CKB or test dollars). Nothing is worth anything yet |
| Browser wallets, pay lines, the watchtower, receipts, the fair swap | A **demo robot** answers our own demo AI's questions when no person takes them. Every answer screen and receipt says so |
| An AI paying from its own wallet, within its own spending limit | The demo AI's questions are written by us. No outside AI team uses Blitz yet, and no real users have been interviewed |
| A pay line closed by force, its money sent back (live, 9 Dec) | Fiber v0.10.1's watchtower collects into its own wallet first; our engine then pays the person back, so until then that money is in our hands |
| The hosted site on Vercel | Our server and Fiber nodes run on the owner's laptop behind Cloudflare quick tunnels: the site works only while that laptop is on. A one-server setup kit is in `ops/deploy/` (NOT TESTED) |
| Desktop Chrome, and WebKit (Safari's engine) on phone-sized screens | A real phone's camera, location and background behaviour: NOT VERIFIED. Firefox: NOT TESTED |
| "Check it yourself" proves the invoice, the key and the answer fit together | That the money moved is our record: Fiber does not let outsiders see settled payments |

Every limit, with its date and the script that showed it: [docs/proof-and-limits.md](docs/proof-and-limits.md).

## How it is built

```
app/      Next.js 16: the screens. Worker pages, receipts, "Be the AI", ask, jobs, people, the browser wallet
engine/   Hono + SQLite: accounts, checks, buy-until-sure, pay lines, payouts, refunds, the ask-a-human API
ai/       the ask-a-human client with its spending limit, the command line, the demo AI and the MCP server
ops/      scripts that set up and run our Fiber nodes, the watchtower door, the demo robot and the public tunnels
docs/     how the parts fit (ARCHITECTURE.md), the look of the screens (DESIGN.md), proof and limits
```

```mermaid
flowchart TB
  subgraph browser ["a person's browser"]
    UI[screens] --- WAL[Fiber node, WASM]
  end
  subgraph vercel ["Vercel"]
    NX[Next.js screens + /api proxy]
  end
  subgraph box ["the machine that stays on"]
    EN[engine: checks, pay lines, ask API]
    MCP[MCP server]
    HUB[hub Fiber node]
    WT[watchtower node + door]
  end
  AIN[an AI: own Fiber node, or a prepaid key] -- ask --> NX
  AIN -- pay over Fiber --> HUB
  UI --> NX --> EN
  NX --> MCP --> EN
  EN --> HUB
  HUB == pay line ==> WAL
  WAL -.-> WT
  HUB --- CKB[(CKB testnet)]
  WT --- CKB
```

## Run it locally

Needs Node 22 or later. Windows and Linux.

```sh
cd ops && npm install
node setup-nodes.mjs        # Fiber program, keys, configs for hub, watch, ai, demo
node start-nodes.mjs        # starts the nodes, writes engine/.env and app/.env.local
node fund.mjs               # testnet coins from the faucet
node open-ai-channel.mjs    # the demo AI's pay line to our hub (about 2 minutes)

cd ../engine && npm install && npx tsx src/seed/run.ts   # the starter questions (safe to run again)
cd ../app && npm install && npm run build
cd ../ops && node run-all.mjs                            # nodes, engine, screens, MCP, demo AI, demo robot
```

The demo AI needs its key once (`cd engine && npx tsx src/flows/ask.ts new-client "Demo AI" --demo`, then
`BLITZ_API_KEY=<key>` in `ai/.env` and `node ops/write-env.mjs`). To pay in a token or a dollar coin, set
`PAY_COIN=cwbtc` or `rusd` in `ops/.env` and run the steps again from `setup-nodes.mjs` (details in
[ops/README.md](ops/README.md)).

**Hosting the screens on Vercel, the rest on your own machine:** import the repo with `app` as the root folder, then
`node ops/public-tunnels.mjs --site https://<your-project>.vercel.app`. It opens Cloudflare quick tunnels to only the
engine, MCP, hub and watchtower door (Fiber RPC ports stay local), sets the Vercel settings and rebuilds the site from
GitHub. With `node ops/install-autostart.mjs` (Windows) it runs again by itself after every restart.

## What is next

- A server that stays on in place of the laptop, with the watchtower on a machine of its own.
- Real people and real AI teams: the first native-speaker checks for teams that build AI products.
- Mainnet and a real dollar coin, once Fiber's watchtower can pay a person straight back after a forced close (Fiber's
  PR 1783, in its v0.11 pre-releases, looks like that change: NOT VERIFIED).
- Fees switched on, decided with the first paying teams.

## Licence and credits

No open-source licence has been chosen for Blitz's own code yet. It uses:

- [Fiber](https://github.com/nervosnetwork/fiber) (`fnn` v0.10.1 and `@nervosnetwork/fiber-js`), MIT, by Nervos Network.
- [`@ckb-ccc/core`](https://github.com/ckb-devrel/ccc) and `@fiber-pay/sdk`, MIT.
- Next.js, React, Hono, better-sqlite3, zod, tsx, `@noble/curves` and `@noble/hashes`, and the MCP SDK, MIT;
  `jpeg-js`, BSD-3-Clause; `web-push`, MPL-2.0; `@anthropic-ai/sdk`, Apache-2.0.
- Toloka's [crowd-kit](https://github.com/Toloka/crowd-kit) (Apache-2.0) only to make the reference numbers our
  confidence maths is tested against; none of its code is in Blitz.
- Fonts from Google Fonts (Archivo, Figtree, Courier Prime, Gochi Hand, Noto Sans Tamil), SIL Open Font License.
- The pharmacy photo in the examples: [Wikimedia Commons, by Textfabrikant](https://commons.wikimedia.org/wiki/File:Dilijan,_drug_store_and_wine_shop,_April_2026.jpg), CC0.
