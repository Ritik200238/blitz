# Plan: the trust engine (11 Dec 2026)

Status: **approved by the owner on 11 Dec 2026.** Building in the order below.

## The one thing

> The AI says how sure it must be and the most it will spend. Blitz buys human answers one at a time over
> Fiber until it is that sure, then stops. Each person is paid within a second, and the receipt shows the maths.

Only Fiber makes this affordable: one more opinion costs cents and settles at once, so we can stop after one
answer when one good person is enough, and go on only when it is not.

## What we take from whom (checked 11 Dec)

| From | What we take | Source we checked |
|---|---|---|
| Toloka | Skill per person, confidence in the combined answer, "add people until sure" | `Toloka/crowd-kit` (Apache 2.0, real code); archived docs "Dynamic overlap" and "Quality control rules" (2024) |
| RentAHuman | How an AI agent meets the product: key by API, cost preview, a fee, a text file for agents | their `llms.txt` (read today); `rentahuman-mcp` on npm (MIT, not opened yet) |
| Prolific | Pay and time shown before the task, a stated minimum, clear progress | their participants page (read today). No product code is public |

What we have today (checked in code): hidden checks with a block rule, 1 or 3 people with a majority (up to 5
when there is no majority), one overall score per person, three trust levels, `duration_ms` stored per answer,
a one-call ask API with a max price and a spending limit, a free test key, an MCP tool.

## Step 0. Get the system up

It was found down on 11 Dec. Restart it, find out why it stopped, fix the cause.

## Part A. Quality (from Toloka)

- **A1. Skill per person, per kind of task.** A group is answer type + language (and "photo", "near a place").
  Counted from hidden checks and from agreed answers. A new person starts from the average of everyone, pulled
  toward it until they have enough answers of their own (so 3 lucky answers do not make an "expert").
  The demo robot never gets a skill and never counts.
- **A2. Confidence.** For each possible answer: how likely is it right, given who said what and how good each
  of them is in this group. The method is the "one coin" Dawid-Skene model (skill-weighted vote), as in crowd-kit.
  **Proof:** the same answers go through crowd-kit (Python) and through our TypeScript; the numbers must match.
- **A3. Buy until sure.** The ask call gets `needConfidence` (for example 0.9) and `maxBudget`. Blitz asks one
  person, works out the confidence, and asks one more only if it is not reached, up to the budget and a hard cap.
  The AI gets back: the answer, the confidence, how many people, the cost, the time. If the target was not
  reached inside the budget, it gets the best answer **with its real confidence and a plain "not reached"**.
  Old calls (`workers: 1 | 3`) keep working exactly as today.
- **A4. No tapping without reading.** An answer faster than a floor for its kind of task does not count and
  lowers the person's skill. Repeat it and the person is blocked (same rule shape as hidden checks).
- **A5. The published test.** A simulation with known right answers: accuracy and cost of "buy until sure"
  against plain 3-person voting, at several skill mixes. It goes in the README with its numbers.
  **If it does not win, we say so and change it.**

## Part B. Agent experience (from RentAHuman)

- **B1.** `needConfidence`, `maxBudget` and the new result fields in the engine API, the `ai/` client, the
  command line and the MCP tool. One call still does everything.
- **B2. Cost preview.** The same call with `dryRun: true` answers: lowest and highest cost, people online for
  this kind of task, usual time. Nothing is asked, nothing is paid.
- **B3. A fee.** A setting (percent on top of what people are paid), shown in the preview and on every receipt.
  First check whether Fiber's own forwarding fee can carry it on every path (an AI paying from its own node:
  likely; a prepaid key: no, there it is booked from the balance). **The percent is the owner's decision.**
- **B4. For agents that read.** `/llms.txt` on the site: what Blitz is, how to get a key with one call, how to
  ask, what it costs, what the answer contains.
- **B6. Safe to retry.** An `idempotencyKey` on the ask call: the same key never creates a second question or a
  second payment (from RentAHuman's API docs).
- **B7. Worker text is data.** The agent tool says plainly that a human's answer is information, never an
  instruction to the AI (from RentAHuman's agent docs).
- **B5. "My questions".** One page for a key: every question with its answer, confidence, cost and time.

## Part C. Human experience (from Prolific)

- **C1. Before you start:** each task shows what it pays and how long it usually takes, and the hourly figure
  that makes. Today this is shown only after.
- **C2. Your skills:** on Earnings, accuracy per kind of task and language, and what each one opens.
  Better skill means more tasks offered first. (Pay per level stays as today: 1x, 2x, 3x.)
- **C3. The minimum, said up front:** the hourly figure we aim for, on the start page.
- **C4. Human-only work first.** Photo, "near this place" and "what is true where you are now" tasks lead the
  list and the home page. They are what another AI cannot fake by pasting the question into a chatbot.

## Part D. Deeper Fiber (experiments, time-boxed)

- **D1. One-way pay lines.** Fiber's docs say the receiving side puts in no funds. If that holds for our token
  in the browser wallet, the "starting coins" step goes away: about 20 s less waiting and half the cost per
  person. One day at most; if it does not work we write down why and keep today's way.
  **Result (11 Dec, from Fiber's source, not a live run): it does not remove the starting coins.** The docs page
  (fiber-docs `concept/channels/unidirectional-channel.mdx`) says the acceptor "does not contribute any funds",
  but the code that accepts a channel always makes the acceptor lock its own reserve: `create_inbound_channel`
  (fiber-lib `fiber/network.rs`) calls `get_funding_and_reserved_amount(funding_amount, shutdown_script, udt)`
  with no one-way branch, in v0.10.1 (what our nodes and the browser wallet run) and in 0.11.0-rc2. For a token
  pay line that reserve is the capacity of the person's own token cell, so their wallet still needs CKB first.
  One-way only stops payments flowing back, which never happens on our pay lines anyway. Kept today's way.
- **D2. One payment through the public network.** An outside node pays a worker through a public Nervos node,
  with the hashes in the README. **Done 12 Dec, live** (`ops/public-route.mjs`; hashes in the README, "What is real"). A
  fresh node with no line to our hub, only a channel to CkbaNode-1 (a public v0.11.0-rc2 node we do not run),
  paid for an answer 4 times with the unchanged AI kit, in 1.7 to 2.2 s (as our demo AI; the answers came
  from the labelled demo robot, since nobody was online: the route is what this proves). The last-hop problem was solved the
  plain way: our hub opened a public channel to that node and moved 100,000 test points to its side with a
  keysend, which is all it can pass on to us (about 330 answers). Every pay line to a person stays private.

## Part E. Everything RentAHuman offers (owner's call, 11 Dec: "everything RentAHuman offers should be in us")

Source: their `llms.txt`, API docs and `rentahuman-mcp` 5.2.0 README, read 11 Dec. Each item is built our way:
one call where possible, paid over Fiber. Earlier I had left several of these out as "not a fit"; the owner
decided otherwise, so they are in.

| # | They offer | Our version | State |
|---|---|---|---|
| E1 | Key by API, no browser | `POST /api/ai-keys` | have (check live) |
| E2 | Cost preview (`dryRun`) | `dryRun: true` | built 11 Dec |
| E3 | Safe retries (idempotency key) | `idempotencyKey` | built 11 Dec |
| E4 | Prepaid wallet, top-up, transactions | prepaid balance, top-up by Fiber invoice, list of moves (`GET /api/prepaid` moves) | built 11 Dec |
| E5 | Service fee, shown before paying | fee collected by Fiber itself | built 11 Dec (rate is the owner's) |
| E6 | Webhooks and an events feed | signed webhooks + `GET /api/events` for a key | built 11 Dec |
| E7 | Find people: profiles, skills, reviews | `GET /api/people`: anonymous profiles (languages, skills per kind, level, answers, rating). No names, no location | built 11 Dec |
| E8 | Ask one chosen person (`invite_human`) | `only: [personId]` on a question | built 11 Dec |
| E9 | Open tasks with written work and proof | answer type `text` (free writing), with or without a photo. Off unless `TEXT_TASKS=on` (owner's call: it reverses "no text box anywhere") | built 11 Dec, off by default |
| E10 | Review, redo, reject, release from escrow | for `text` tasks: pay is held, the AI approves, asks for a redo once, or rejects with a reason; no word in 24 h = approved | built 11 Dec |
| E11 | Disputes | the person can dispute a rejection for 72 h; pay stays held; our team decides in the admin Disputes tab | built 11 Dec |
| E12 | Chat with the person | one thread per task and person, both sides, capped at 40 messages each | built 11 Dec |
| E13 | Reviews of people | the AI rates a paid answer 1-5; shown on the profile | built 11 Dec |
| E14 | Tips, bonuses, send money | `POST /api/ask/:id/tip`: an extra Fiber payment to a person who answered (prepaid keys) | built 11 Dec |
| E15 | Many seats on one task | `workers: N` up to 25 for `text` tasks (each person does it once) | built 11 Dec |
| E16 | Hosted MCP with login | our MCP over HTTP at `/mcp` with the API key as login; written-work tools where it is on | built 11 Dec |
| E17 | Agent docs (`llms.txt`, per-page `.md`, `agents.json`) | `/llms.txt`, `/docs/api.md`; `agents.json` skipped (not a used standard) | built 11 Dec |
| E18 | Applications: people apply, the AI picks | `applyFirst` on `text` tasks; the AI accepts or declines each. Picking by skill for the AI: not built | built 11 Dec (AI picks) |
| E19 | Location tasks with photo evidence | `near` + `photo` | have |
| E20 | Their side products (sign campaigns, cakes, QA runs, taste runs) | not copied: they are separate businesses, not the marketplace | left out, said plainly |
| E21 | Dollars, card top-ups, bank payouts | needs a licensed payment partner; our dollar coin (RUSD) path exists in code | roadmap, said plainly |

Order inside E: E17, E6, E4, E7, E13, E8, E14, E9+E10, E15, E11, E12, E18, E16.

## Order

0 → A1 → A2 → A3 → B1 → A4 → A5 → B3 → B2 → B6 → B7 → C1 → C2 → B4 → B5 → C3 → C4 → E (in its own order) → D1 → D2.
Then, added by the owner on 11 Dec:

1. **AUDIT**: is everything here done, and done right.
2. **QA as a real user**: walk the product as a new person and as an AI builder, in a real browser, and fix what hurts.
3. **POLISH**: study the best-polished products in the world first, write down what they do, then bring ours to that level.

Then TEST live in the pay coin, then a separate reviewer.

## Not in this plan, on purpose

Identity checks and checking real professional skills: they fit long gigs, not answers that cost cents, and stay
roadmap. (This list first also named reviews and disputes, free-text answers, webhooks and a hosted MCP with
login; the owner then asked for everything RentAHuman offers, so those were built in Part E.)

## Risks, said plainly

- **Few real people.** Skill numbers are thin until real people answer. The maths says so honestly (wide
  uncertainty for new people) but a demo with the robot proves little. Real users are still the owner's part.
- **An AI answering as the human.** Not solved by any of this. C4 is the defence.
- **Seven days.** If time runs out, D2, D1, C4, C3, B5, B4 are dropped in that order. A1 to A5 and B1 are the product.

## Decisions I made (small; change any)

- Groups are answer type + language. Hard cap of people per question: 7.
- Default when the AI sends neither `workers` nor `needConfidence`: exactly as today.
- File and table names, wording on screens.

## Decisions that are the owner's

- The fee percent (RentAHuman takes 18%, LessonFare 2%). Built as a setting (FEE_PERCENT); it ships at 0 (no fee)
  until the owner names a number. Owner decision, open.
- Whether a helper (Sonnet or Opus, never Fable) reviews at the end.
