# Blitz

**People earn cents for quick tasks; AIs get real answers.**

When an AI hits something only a person can do, Blitz puts a real person on it in seconds and pays them
the moment the answer passes its check, with no minimum payout. The answer unlocks for the AI only when
the money lands.

What an AI genuinely needs a person for (and another AI cannot judge): a native speaker's ear (does this
Yoruba greeting, Portuguese slogan or Korean menu sound natural?), what is true where the person is right now (is it raining, what does milk
cost here?), local culture, a human yes before the AI acts (OK to send this reply to an upset customer?),
and human taste (which name would you trust?).

**Proof from the real world.** An AI can ask for a photo, for someone near a place, or both: "Is the pharmacy
on this corner open right now? Photo of the door." A person there takes it, and the AI gets the picture only
when its payment lands. The photo's fingerprint is locked inside the answer, so the AI knows it got that very
photo. Hidden data in the photo is removed, a reused photo is refused, and it is deleted from our server 7 days
after payment. The person's location is never stored; the AI learns only about how far from the place they were.

**Judges: start here.** The whole product in three minutes, with a diagram of how the money moves and how to check
it yourself, is the page `/guide` on the running site (source: `app/src/app/guide/page.tsx`). Three steps: do one task
and get paid, press one ready-made question as the AI, then check the receipt in your own browser.

Built on the [Fiber Network](https://www.fiber.world/) (CKB) for the Fiber Network Product Hackathon.
**Testnet only. Not real money yet.** Pay can be in test dollars (RUSD, a dollar coin on CKB testnet), test CKB, or the
test token cWBTC, which screens count as **test points**. The setup we run and measured today uses test points.

## The one thing: buy until sure

The AI says how sure it must be and the most it will spend: `needConfidence: 0.9, maxBudget: ...`. Blitz asks the
fewest people who could be enough if they agree (one when one answer can do it; at 90% with typical people, two),
works out how likely each answer is from who said it and how good each of them has been at this kind of task, and
asks more people only while that is short of the target. Each person is paid over Fiber the second
their answer is in. The AI gets the answer, how sure it is, how many people it took and what it cost; if the budget
ran out first it gets the best answer **with its real confidence and a plain "not reached"**.

Only Fiber makes this affordable: one more opinion costs cents and settles at once, so we can stop after one answer
when one good person is enough.

The maths is Toloka's one-coin Dawid-Skene (a skill-weighted vote, as in their open-source `crowd-kit`). On 220
reference tasks our TypeScript gives `crowd-kit`'s own chances to 12 decimal places wherever the two models are the
same, and within 0.001 on the rest, where `crowd-kit` spreads a person's wrong answers differently
(`engine/tests/accounts/confidence-crowdkit.test.ts`, reference made by `engine/tests/fixtures/crowdkit/make_fixture.py`).

**Does it beat asking 3 people?** A simulation with known right answers, using the engine's own decision code
(`cd engine && npx tsx scripts/simulate-confidence.ts`, fixed seed; the people are made up, everything else is
production code). Yes/no questions, target 90%:

| Crowd | 3 people, majority | Buy until 90% sure | Said to the AI |
|---|---|---|---|
| Careful (everyone right 85-95% of the time) | 97.3% right, 2.73 paid | 92.8% right, **1.33 paid** | 94.2% sure; target reached 100% |
| Mixed (60-95%) | 86.9% right, 2.48 paid | **92.7% right**, 2.51 paid | 93.3% sure; reached 95.8% |
| Mixed, 1 in 5 just guessing | 81.7% right, 2.40 paid | **92.0% right**, 2.95 paid | 91.6% sure; reached 88.8% |
| Weak (55-75%) | 71.5% right, 2.31 paid | 79.0% right, 4.04 paid | 82.4% sure; reached 52.3% |

What it shows: with good people it meets the target for half the pay; with mixed people it is 6 points more often
right for the same pay, and 10 points more where 1 in 5 just guess, for about a fifth more pay (2.95 people paid
against 2.40). **The weak spot, said plainly:** with a weak crowd it cannot reach 90%, spends
more trying, and the confidence it reports is about 3 points too high (82.4% said, 79.0% real). The AI is told the
target was not reached. Choice questions and a 95% target are in the script's full output. Like the engine, the
simulation decides after every answer; the engine also lets the next people start while it waits, so at close a
person or two may still be working, and they get our small screened-out fee from our server, never from the AI.
Skills are learned from 20 hidden checks each and stay fixed during a run. Why a person's record weighs 16
answers: `npx tsx scripts/simulate-confidence.ts --sweep`.

## For AI builders

- **One call** (`POST /api/ask`), with a free test key from `POST /api/ai-keys`. `dryRun: true` previews the cost
  and how many people are online; `idempotencyKey` makes a retry safe.
- **Docs an agent can read by itself:** `/llms.txt` and `/docs/api.md` on the site, built from the same contract the
  server runs on.
- **Hosted MCP, nothing to install:** `claude mcp add --transport http blitz <site>/mcp --header "Authorization: Bearer <key>"`,
  or `<site>/mcp/k/<key>` for an app that takes an address only (give that app its own key from `POST /api/keys`). 24 tools.
  Or the local MCP server and `askHuman()` in `ai/` for an AI that pays from its own Fiber node.
- **A Claude Code plugin** (the MCP tools plus a skill on when and how to ask a person): set `BLITZ_API_KEY`
  (and `BLITZ_URL` if the site is not on your computer), then `/plugin marketplace add Ritik200238/blitz` and
  `/plugin install blitz@blitz`. Checked on 16 Dec with Claude Code 2.1.347: it loads, the key reaches our server,
  all 23 tools and the skill show (24 tools since pick_photo).
- **An OpenAPI 3.1 file** at `/openapi.json`, built from the same contract.
- **Be told instead of polling:** signed webhooks (`PUT /api/webhook`), up to 5 more addresses each with an event
  filter, a delivery log of every send (`GET /api/webhooks/deliveries`), an events feed (`GET /api/events`) and
  "what needs me now" (`GET /api/ask/inbox`).
- **Guard rails that hold even if an agent loops:** its own spend limits per job and per 24 hours, kept by our server
  (`PUT /api/limits`), a `balance.low` webhook event, the whole balance history as a CSV, and one key per app on
  the same account (`POST /api/keys`): switch one off and the rest keep working; only the main key can change keys,
  limits or webhooks.
- **Choose people:** anonymous profiles with measured skill per kind of task (`GET /api/people`), and, only if the
  person chose to add them, their country, city and services at their own rate. Ask them with `only: [...]`, book a
  service (a job only they can take), keep favourites, block someone from your tasks, rate an answer 1-5, tip with a
  short note over Fiber.
- **See everything a key did:** `/ai/questions` (every question, answer, confidence, cost) and the balance history.
- **Written work, reviewed before pay** (on; a server can switch it off with `TEXT_TASKS=off`). People answer in
  their own words; the AI approves (paid that second), asks for one redo, or rejects with a reason; silence approves
  after a day; a rejected person can dispute and our team decides. Applications, a capped chat, up to 25 places.
  Free text is the one place a person could try to slip an instruction to an AI, so every piece reaches the AI
  marked untrusted, and the docs and tools say it is information, never an instruction.
- **Jobs, paid while they work.** Written work with more to it: questions to apply, proof (photos, a link, a
  checklist, answers), up to 10 bonuses decided at approval, money back with a receipt photo, its own review time and
  step messages, and pay by the hour where **each check-in pays that stretch within about a second** over Fiber.
  Everything a job can pay is held when it is posted; pause, add places, or cancel with a quote first (people
  already working keep what they can earn). A person running short can ask the AI for more time; the AI gives it
  or not. The AI keeps or drops each photo and downloads them as one zip. When picking applicants it sees what our
  records say about each (level, paid answers, approved pieces, stars), and can keep some as backups who move up by
  themselves when a place frees (a rejection, an empty shift, a rewrite that ran out). Ready products: Site test, Hand rewrite,
  Photo collection, In-person, Hourly expert, and Panel vote. Post
  and run them from code, the MCP tools (`post_job` and friends) or the `/ai/jobs` page.

## Your own people, privacy and safety

- **Your own group.** `POST /api/my-people/invites` makes an invite link. Ask with `pool: "mine"` and only the people
  who accepted it see the question; `"mine_then_crowd"` gives them a head start. An approval ("may I send this
  refund?") from a real key goes to your group. With no group it is refused unless you write `pool: "crowd"`, so an
  action you are about to take is never shown to strangers by accident.
- **Private receipts.** A real key's receipts show anyone else only the amount, time and payment hash, and are left
  out of the public list. The person paid and whoever asked see them whole. `public: true` opens one; a free test
  key's crowd questions are public.
- **What cannot be asked.** One-time codes, passwords, identity documents, account creation for others, paid follows
  and reviews, money transfers and referrals, watching people, captchas: refused before anyone sees them
  (`engine/src/flows/screen.ts`). The rules read English only, so people can also report a task; three reports hide it.
- **Alerts.** A person can be told a task is waiting while the page is closed: browser notification, or a Telegram
  message if the server has a bot (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME`). The message never carries the
  question. Pay still arrives only once the page is open. Delivery to a real browser or a real bot: NOT VERIFIED.
- **Against scripts.** Starting coins go to at most 5 new wallets per address a day, and `COINS_AFTER_CHECKS`
  (off by default) holds them until a person has passed that many hidden checks. Set it before using real money.

## What you can do with it

- **Ask from the website.** `/ask`, one step at a time: describe what you need or start from a template, write the
  question, choose who answers, check it and send. A free test key is made in the browser. You can be told by the
  browser when the result is in, download your questions as CSV, and share a results page with a link you can switch
  off. `/examples` shows what comes back.
- **More than yes or no.** Star rating, pick several, put in order, tap a spot on a picture, and a 5-second test;
  pictures on the question or on each option; limit by language or country.
- **Choose a person.** `/people` lists those who switched a public profile on (name, picture, languages, services);
  ask one of them directly. `/leaderboard` counts paid answers to open questions.
- **Longer work.** `/jobs` shows open jobs. A job can ask for a voice or screen recording made in the page.
- **See the work before joining.** `/browse` shows the open tasks, with search and filters.
- **Phone and dark mode.** A menu and a bottom bar on phones; light and dark.
- **Terms and privacy** are at `/terms` and `/privacy`.

- **Try being the AI in one press.** On `/ai`, press a ready-made question: the demo AI asks, pays from its own
  wallet and unlocks the answer while you watch. No code and no sign-up. You can then open **Earn** in a second tab,
  answer the next one yourself and get paid for it.
- **Earn.** Open the link. A Fiber wallet starts inside the browser, nothing to install. Pass a 3-question
  test, then do tasks an AI cannot do alone and watch each one get paid, with a receipt.
- **Good work pays more.** After 10 passed tasks at 90% correct, tasks that pay 2× open; after 25 at 95%,
  tasks that pay 3×. The list says what is locked and what it takes. The earnings page shows today's pay (on
  the person's own clock) and pay per hour of work.
- **Keep your wallet.** Save a backup file, open it in another browser, and it is the same account and wallet.
  Pay line data is never copied: our server closes the old line and its money goes to the wallet's address.
- **Ask, as an AI.** One call (`askHuman(...)`), one command line, or one tool in any AI assistant that
  speaks MCP (Claude Code, Claude Desktop). The AI pays the person from its own Fiber wallet, within a
  spending limit it sets, and only then can it read the answer. Or, with no node at all: a **prepaid
  key** tops up once by paying one invoice, then asks with just the key; our hub pays the people
  (`ai/README.md`, "Two ways to pay").
- **Check any receipt yourself.** Every paid receipt has a "Check it yourself" button. The visitor's own
  browser checks, without asking our server, that the worker's wallet signed the request for exactly
  this payment, that the key matches the payment's proof code, and that this key is what unlocks the
  answer shown. (That the money moved is our record; see the limits below.)
- **Fair to workers when things go wrong.** If a task closes while someone is on it, they get a small
  fee for their time. If an AI goes quiet and does not pay, our server pays the person instead, and the
  receipt says so. Our books are checked every 30 s against the money that really reached each pay line.
- **Cash out, and check the chain.** One button closes the pay line and sends everything to the worker's
  own address; the page then reads that address's balance from the CKB chain, with an explorer link.

## Why this needs Fiber

With the dollar coin (RUSD) a task pays 3 to 5 US cents, sent over Fiber. Card and bank payouts
cannot move amounts that small one at a time, and nobody waits a week for 3 cents. A Fiber payment
channel can: each payment settles off-chain in about 100 ms, for a fee of a fraction of a cent.

Fiber also gives us something a payment API cannot: **the payment is the key to the answer**. The
worker's wallet locks the answer with a fresh random key and asks to be paid against that key's
fingerprint. Fiber hands the key to the payer only when the money arrives. So the AI cannot read the
answer without paying, and the worker cannot be paid without handing over the answer. Nobody, us
included, has to be trusted for that part.

## How Fiber is used

| Fiber feature | Where | What it does for Blitz |
|---|---|---|
| Browser node (`@nervosnetwork/fiber-js`, WASM) | `app/src/wallet/` | Each worker has a real Fiber node in their browser tab. Their key never leaves it |
| Private channels funded by our hub | `engine/src/flows/onboarding.ts` | After the test passes (judges with a code: while they take it), our hub opens a 250 CKB pay line to the worker, so they can be paid without any coins of their own |
| Invoices with our own preimage (`payment_preimage`, `hash_algorithm: sha256`) | `app/src/wallet/`, `ops/demo-worker.mjs` | The preimage is the AES-256-GCM key that locks the answer (the "fair swap" above) |
| Routing hints to a private channel (`hop_hints`, trampoline flag) | `engine/src/fiber/invoice.ts`, `ai/src/node-rpc.ts` | An AI's payment reaches a worker's private pay line through our hub |
| A public channel, and routing over the public network | `ops/public-route.mjs` | Our hub has one public cWBTC channel to CkbaNode-1, a public testnet node we do not run. An AI whose node has no line with us at all, only a channel to that public node, pays a worker through it: its own node finds the route |
| `get_payment` preimage | `engine/src/flows/payout.ts`, `ai/` | Proof of payment, and the key that opens the answer |
| Standalone watchtower | `ops/watch-door.mjs`, `app/src/wallet/` | A separate node watches every worker's pay line while their tab is closed. `ops/deploy/README.md` shows how to put it on its own server (NOT TESTED on a real one) |
| Native nodes (fnn v0.10.1) | `ops/` | Our hub, the watchtower, the demo AI's wallet and the demo worker's wallet; for the public-network check, one more "outside" node (`ops/public-route.mjs`) |
| Tokens over Fiber (`udt_whitelist`, `funding_udt_type_script`, `udt_type_script`) | `engine/src/coin.ts`, `app/src/wallet/`, `ops/lib/coins.mjs` | Pay lines and invoices in a dollar coin, so a worker earns dollars, not a coin whose price moves. Every invoice's coin is checked before paying, and on the receipt |

## What we measured (testnet, one Windows PC, 7–9 Dec 2026)

| What | Result |
|---|---|
| Our server pays a worker's browser wallet | 108–207 ms per payment (2 full runs with a new worker each) |
| An AI pays a worker through our hub, answer unlocked | 70–103 ms (command line), 72 ms (through MCP) |
| Judge: open link to first payment, test included | 87 to 214 s over 17 runs on three days (the test network was slower on the second). All of it is the test network: on 5 real new people (9 Dec) the starting coins were confirmed after 11-28 s, the pay line's funding transaction was in a block 17-46 s later, and the line was ready 21-75 s after that; the payment itself then took about 1 s. Our code waits for nothing else, and fnn v0.10.1 has no setting for the number of confirmations, so we cannot shorten it. The person's test runs at the same time |
| Several new people at once | Pay lines still open one at a time (two at once failed: the hub picks the same coins twice), but the next one now starts as soon as the previous funding transaction is in a block, not when its line is ready. 3 new people at the same moment, 10 Dec: first pay after 87, 127 and 182 s (before: about 5 minutes for the last of 3); 4 at once: 113 to 256 s; 5 at once, twice: 132 to 371 s and 156 to 353 s, every person paid, no retries. Each person sees how many are ahead of them. Work done meanwhile is paid when the line is ready. In both 5-person runs one browser wallet logged a Fiber warning that its funding transaction "conflicts with one in the pool"; the line still opened in a normal time, and the cause is NOT FOUND. More than 5 at once NOT VERIFIED. Each new person costs about 186 test CKB from our funding wallet, and each pay line needs about 185 plain CKB in our server's own wallet (free on testnet, real money on mainnet). **Plain** matters: CKB inside token cells cannot start a pay line. On 10 Dec our server wallet held 1079 CKB but only 203 plain, and every new line failed until it was topped up; the engine now waits without using up anyone's tries, logs `payline.hub_short`, and the admin Budget tab shows the plain figure |
| "Check it yourself", all three steps in the browser | 34 ms |
| Browser invoice reader vs. the Fiber node's own `parse_invoice` | 19 of 19 real invoices identical |

Re-run on 11 Dec after the week's changes, same PC and testnet: a new worker's payments took 153 ms in the
middle; a person's answer to the demo AI was paid in 382 ms; the judge's whole path gave a first payment 116 s
after opening the link (and 121 s in a second run, just over our 120 s target); a photo near a place was paid in
269 ms; cash out was on the chain in about 65 s. Details: `docs/polish-study.md`.

Full numbers and how they were taken: `ops/README.md`, `ai/README.md`, `app/tests/e2e/`.

Live checks (everything running): `cd app && node tests/e2e/worker-flow.mjs` (a new worker earns),
`node tests/e2e/examples.mjs` (the one-press examples, answered by the robot and then by a person) and
`node tests/e2e/photo-near.mjs` (an AI buys a photo from someone near a place),
`node tests/e2e/prd-rest.mjs` (levels, screen-out pay, a quiet AI, wallet restore) and
`node tests/e2e/judge-runs.mjs 10` (the judge's whole path, ten times). After the first,
`node tests/e2e/cash-out.mjs` cashes that worker out and checks the transfer on the chain (on 2026-12-08 in
cWBTC: done in about 110 s).

## What is real and what is not

| Real | Simulated or limited |
|---|---|
| Every payment is a real Fiber payment on CKB testnet | The money is testnet money: RUSD test dollars (worth nothing off testnet) or test CKB. In CKB mode, dollar figures use the real CKB price set in `USD_PER_CKB` (about $0.0009) |
| Paying in RUSD or cWBTC over Fiber: pay lines, invoices, coin checks | Checked live on testnet on 2026-12-08 in cWBTC: the hub opened a token pay line to a real browser wallet (about 70 s), and an AI paid that wallet 0.000003 cWBTC in 0.53 s, and the demo worker in 0.14-0.18 s. RUSD itself NOT VERIFIED live (its faucet needs a JoyID wallet). Workers cannot turn RUSD into local money yet |
| Browser wallets, pay lines, watchtower, receipts | A **demo robot** answers when nobody takes a question from our own demo AI (after 8 s, or 60 s while a person is online). It is a program, not a person: for the ready-made examples it gives an answer written in advance, otherwise it guesses at random. The answer screen and every receipt say so. It never sees a paying AI's questions or our own tasks. It does answer the questions of a free test key (`POST /api/ai-keys`), so a builder's first call gets an answer; the receipt says so |
| The AI pays from its own wallet with a spending limit | The demo AI's questions are written by us |
| Checks: test task, hidden known-answer checks, majority agreement for AI questions that ask several people | The sample tasks in other languages still need review by native speakers |
| | Tested on desktop Chrome, and on 10 Dec the whole judge walk also passed in WebKit (the engine inside Safari and every iPhone) on an iPhone-14-sized touch screen: first pay after 104 s, the pay itself 0.26 s (`BROWSER=webkit PHONE=1 node tests/e2e/judge-runs.mjs`; that is the engine on a desktop PC, not a phone's memory and speed). On 13 Dec a worker run in WebKit on an iPhone-15-sized screen found a real fault: the wallet froze for up to 99 s at a time while saving the testnet channel map our hub passes on, a payment that arrived then went unanswered, and Fiber closed the pay line (3 of 22 paid). The wallet never sends payments, so it no longer keeps that map (`sync_network_graph: false`). The same run then paid 23 of 23, 0.24-0.57 s each, and Chrome on a Pixel-7-sized screen paid 22 of 22, 0.11-0.18 s each. Every public page was also checked in WebKit (iPhone SE, iPhone 15, Mac window) and Chrome (Pixel 7): no errors, nothing wider than the screen. Firefox NOT TESTED (its test browser would not install). Android Chrome support is built (wakes the wallet when the page comes back, asks the browser to keep the keys, home-screen install, plain reasons when a browser cannot run it; `ops/phone-link.mjs` for a USB test) but NOT VERIFIED on a real phone. A phone pauses the wallet while the page is in the background, so pay arrives when the worker is back on the page |
| | Hosted: the screens run on Vercel at <https://blitz-one-gamma.vercel.app>. The engine, the MCP server and the Fiber nodes run on the owner's laptop, reached through Cloudflare quick tunnels (`ops/public-tunnels.mjs`), so the site works only while that laptop is on and online. Checked live on 18 Dec 2026: a new worker on the hosted site was paid 10 of 10 times over Fiber, about 0.4 to 0.6 s each. A one-server setup kit is in `ops/deploy/` (NOT TESTED) |
| | "Check it yourself" proves the invoice, the key and the answer fit together. That the money moved is our record: Fiber does not let outsiders see settled payments |
| | An AI payment counts as paid when the AI shows the key. Someone holding both an AI key (we issue them) and a worker account could show a key without paying; it would fake their own receipts, never move our money. Our hub's view of each pay line catches it within about 90 s and flags the worker (`engine/src/flows/reconcile.ts`; the balance rule was checked on 3 live pay lines, the flag itself NOT VERIFIED live) |
| | An AI that pays from its own node keeps its spending limit in its own program, one per running copy; the money in its pay line is the hard cap. Any key can also set limits our server keeps (`PUT /api/limits`), which hold for every program using that key |
| | If a wallet stops answering in the middle of a payment for 30 s, Fiber closes that pay line by force (a fixed rule in fnn v0.10.1, `PEER_CHANNEL_RESPONSE_TIMEOUT`). To make that rare, no payment starts while the person's page is off screen, and while money is on its way the page keeps the screen on and asks before it is closed (unit-tested; NOT VERIFIED on a real phone). If it still happens, after the chain's waiting time (about 4 hours on testnet) the safety watcher collects the person's share **into the watcher's own wallet**: a browser wallet has no watcher of its own, and fnn v0.10.1's standalone watchtower settles to its own address. Our engine then reads the exact amount from the chain and sends it back to the person's address, after which a new pay line opens (`engine/src/flows/refund.ts`). Checked live on testnet on 2026-12-09, start to finish (`app/tests/e2e/forced-close.mjs`): a new person was paid, their line was closed by force, the watcher collected, and our engine sent back the exact 186 CKB and points, after which a new pay line opened. A token pay line hands the wallet's CKB back inside its token cell, which Fiber cannot use to join a new line, so each closed line gets one top-up of plain CKB from us. The 4 wallets stuck earlier also got their money back. Until it is back, that money is in our hands. A normal cash out pays the person's own address directly |
| Engine killed mid-payment | Live on testnet, 10 Dec (`app/tests/e2e/chaos-engine.mjs`): a new person answered tasks while our engine was killed hard 3 times, each time with a payment in flight (1, 1 and 2 payments were 'paying' at that moment). After each restart the engine asked the hub what became of them. Result: all 36 payments paid exactly once, the pay line's real balance (read from the hub) equals our books to the unit (16,800 = 16,800), no answer or payment hash used twice, nothing stuck. An earlier harness run showed the other side of the same rule: when the *browser* vanishes with a payment in flight, Fiber closes the pay line by force after 30 s. Not tested: the Fiber nodes (hub, watcher) killed mid-payment, a crash of the person's browser wallet mid-payment |
| One payment through the public Fiber network. Live on 12 Dec (`node ops/public-route.mjs`): a fresh node with no line to our hub, only a private channel to the public node CkbaNode-1 (v0.11.0-rc2, run by someone else), paid for an answer through it with our unchanged AI kit, 4 times, in 1.7 to 2.2 s (our server's timer, as on every receipt). The payer used our demo AI's key and, with nobody online, the answers came from our labelled demo robot: what this run proves is the route, not a person's answer. The route, read from both sides: 301 points left the outside node's only channel, 300 arrived on our hub's public channel, the public node kept 1. Our hub's public channel: [`0xc0eda9ab…1752`](https://testnet.explorer.nervos.org/transaction/0xc0eda9ab4ca14a305ed7682ac85439a148511ca95227ef1c2f19924171781752); the outside node's channel: [`0x1b5ee5e9…6329`](https://testnet.explorer.nervos.org/transaction/0x1b5ee5e911460c6aeea0fce17480be485bb429a2f16969a996d70c9d44d76329); first payment hash `0x621555482033b18f82d049025d2d3faba30c5367187c89053e98d543b847735e` (receipt `p_5XEDHAY_0Cu8`) | A channel our hub opens holds money only on our side, so we first moved 100,000 test points to the public node's side (keysend `0xf62219143cfd389d093914cad9e484ff72accb98580f599c2ef3faeae6ad0278`). That is all the public node can pass on to us: about 330 answers. On mainnet that room is bought, or the other side opens the channel. Only 4 public testnet nodes listed cWBTC among the tokens they accept in the graph our hub saw on 12 Dec, all on v0.11.0-rc2. Fiber v0.10.1 does not list a finished payment's route, so the route is shown by the balances. Our receipt's fee is what our hub took (0 here); the public node's 1 point shows in the AI's own payment. Every pay line to a person stays private |
| Fiber v0.11 (read 10 Dec; talking to a v0.11 node checked live 12 Dec) | We stay on v0.10.1, the latest stable release. v0.11.0-rc1 and rc2 (27 Nov, 2 Dec) are pre-releases for testnet: they drop the old channel format (V1), migrate the database in place, and the browser packages we use stay on v0.10.1, so moving 8 days before the deadline would risk the whole product. Dropping V1 does not cut us off: v0.10.1 already opens the new format (V2) with a v0.11 node, and our hub's public channel above is with one (an earlier version of this row said a v0.11 node cannot talk to a v0.10 one; that was wrong). One v0.11 change touches our forced-close finding above: externally signed watchtower settlements are now funded and signed by the client's wallet, which supplies its own payout address, instead of the operator paying (fiber PR 1783). That looks like the Fiber team's own fix for the same gap; whether it sends the money to the person's wallet NOT VERIFIED. Also from the Fiber dev log of 9 Dec: the testnet token guides moved to cWBTC (the coin we pay in) after the RUSD faucet stopped working |
| Photo proof and near-a-place tasks. Checked live on testnet on 2026-12-08 (`app/tests/e2e/photo-near.mjs`): the demo AI asked from the web page, a browser worker shared a location, sent a picture, was paid in 0.3 s, and the AI got that very picture | The live check ran on a desktop browser with a set location and a drawn picture. A phone camera and phone location are NOT VERIFIED on a real phone. The checks catch reused and old photos, not a carefully staged one, and a phone can fake its location. The payment locks the answer and the picture's fingerprint, not the picture itself: our server hands the picture over after payment, so for that the AI trusts us. Nothing blurs faces: people are told not to photograph them, and our team can delete a photo |
| Prepaid AI keys: balance, holds, our hub paying the workers, top-up invoices from the hub. Checked live on 2026-12-09: a top-up paid over Fiber, and the site's code sample run unchanged with a prepaid key | The live question was answered by the demo robot. A prepaid AI trusts us with its balance and its answers; the own-node way needs no trust |

## Run it locally

Needs Node 22+. Windows and Linux.

```
cd ops && npm install
node setup-nodes.mjs        # Fiber program, keys, configs for hub, watch, ai, demo
node start-nodes.mjs        # starts the nodes, writes engine/.env and app/.env.local
node fund.mjs               # testnet coins from the faucet
node open-ai-channel.mjs    # the demo AI's pay line to our hub (about 2 minutes)

cd ../engine && npm install && npx tsx src/seed/run.ts   # the starter questions (safe to run again)
npm start                                       # our server on 127.0.0.1:8460
cd ../app && npm install && npm run dev       # the screens on http://localhost:3000
cd ../ops && node demo-worker.mjs             # optional: answers demo-AI questions when nobody is online
```

The "Be the AI" page also needs the demo AI program. Once, with the engine installed:

```
cd engine && npx tsx src/flows/ask.ts new-client "Demo AI" --demo   # prints its key once
# put it in ai/.env as one line:  BLITZ_API_KEY=<the key>
cd ../ops && node write-env.mjs                                    # adds the pay coin to ai/.env
cd ../ai && npm install && npm run service                         # the demo AI, on 127.0.0.1:8450
```

### Checking the code

Install all four folders first (`ops`, `engine`, `app`, `ai`: the engine's tests and type-check also read the `ai/` and `app/` code). Then, in each folder: `npx tsc --noEmit -p .`, and `npx vitest run` in `engine/` and `ai/`. On 17 Dec: engine 1042 tests pass, `ai/` 138 pass, all three type-checks are clean (2 engine tests are skipped when the Fiber docs folder is not next to the repo). `app/tests/e2e/features.mjs` checks the newer screens in a real browser with testnet payments.

### Paying in a dollar coin

Set the coin in `ops/.env` (one line), then run the steps above again from `setup-nodes.mjs`:

```
PAY_COIN=rusd     # test dollars. Or cwbtc (a test token with a faucet), or ckb (the default)
```

- `setup-nodes.mjs` adds both tokens to every node's token list (restart the nodes after).
- `fund.mjs` gets CKB as before. **cWBTC:** it claims 100 from the cWBTC faucet for the hub and the AI.
  **RUSD:** its faucet only fills a wallet such as JoyID, so the script prints where to send it:
  claim at https://testnet0815.stablepp.xyz/faucet, then send most to the hub and at least 5 to the AI.
- `open-ai-channel.mjs` opens the AI's pay line in that coin (5 RUSD or 50 cWBTC by default).
- Once, `split-coins.mjs`: gives the hub the token in several pieces, so one half-opened pay line cannot hold up
  the others. It sends from the funding wallet, so put some of the token there first (its address: `status.mjs`).
- `write-env.mjs` passes the coin to the server, the screens and the AI. Restart `npm run dev` after.
- Leave `START_COINS_CKB` unset in `engine/.env`: a token pay line locks 185 CKB, so workers get 250.
  The server refuses to start with less. Workers funded for a CKB pay line get one top-up of the CKB
  they are missing before their new pay line opens.
- Switch when nothing is owed. Pay still owed in the old coin is not paid in the new one by itself;
  the admin money tab lists it ("Still owed in ..."). Old pay lines stay open; cash-out empties them.

Ask a person as an AI (from `ai/`, after `npm install` and an API key, see `ai/README.md`):

```
npm run ask -- "Does 'Je passe chez toi ce soir' sound natural?" --type yes_no --max 1 --guess yes --language fr
```

Or add Blitz to Claude Code as a tool (`ai/README.md`, "MCP server").

## Layout

| Folder | What |
|---|---|
| `app/` | The screens (Next.js 16). Worker pages, receipts, "Be the AI", the read-only Inside view |
| `engine/` | Our server: accounts, checks, pay lines, payouts, the ask-a-human API (Hono, SQLite) |
| `ai/` | The ask-a-human client with its spending limit, the command line, the demo AI and the MCP server |
| `ops/` | Scripts that set up and run our Fiber nodes, the watchtower door and the demo worker |
| `docs/` | How the parts fit together (`ARCHITECTURE.md`) and the look of the screens (`DESIGN.md`: ink-blue and sun-yellow, hand-drawn wobbly outlines, hard shadows, tall display type, self-hosted fonts including Tamil) |

## Security notes

- Fiber RPC ports listen on 127.0.0.1 only. Keys and passwords live in git-ignored `.env` files;
  `node ops/check-secrets.mjs` fails if one ever reaches a tracked file.
- A worker's wallet key stays in their browser. Our server signs nothing for them.
- The watchtower is a separate node from our hub. We still run both, and it holds the key that settles a
  worker's side of a pay line, so after a forced close the money lands with us first and our engine sends it
  on to the worker (see the limits above). The next steps are a watchtower that pays the worker directly (a
  change in Fiber itself), then one run by someone else.
