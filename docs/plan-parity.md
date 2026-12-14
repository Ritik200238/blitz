# Plan: everything RentAHuman does, done better on Fiber (14 Dec 2026)

Owner's goal (14 Dec): everything that works on RentAHuman must work in Blitz too, done well and joined up, so Blitz
is the bigger product and people have a real reason to pick it. Built our way, not bolted on.

Source: RentAHuman's own agent docs, read 14 Dec: `llms.txt`, `llms-full.txt`, `docs/api.md` and the tool pages for
bounties, hires, applications, wallet, people, webhooks, taste runs, QA runs, rewrites, check-ins and backups.
Each product of theirs is listed below. They have about 120 AI tools and 13 REST groups; we have 7 AI tools.

**Rule: copy what it does, never their words.** The campaign rules disqualify plagiarism. So we use our own names
and our own text, and write our own code. We never use their brand or product names ("bounty", "taste run",
"RentAKaren") on screen.

---

## 1. The honest picture today

### Where we are already better (checked)

| | RentAHuman | Blitz |
|---|---|---|
| When the person is paid | held, a 4-day review, then a USD balance, then a bank cash-out | in about 0.1–0.2 s, into their own wallet (live receipts) |
| Fee | 18% on top of every payment | 0 now (owner sets it) |
| Who can earn | needs a bank account; no crypto payouts | anyone with a browser wallet, anywhere |
| Is the answer right? | AI review that the docs call "advisory" | hidden checks, skill per kind, "buy until sure" |
| Proof of payment | their word | a public receipt for every payment, with Fiber hashes |
| AI gets a key | email code (6 digits) | one call |
| Approve an AI's action | no | sign-off questions with a countdown |

### Where they are ahead (checked against our code today)

1. **Written work is switched off on our live server** (`TEXT_TASKS=off`). Seven of our matching features sit behind it.
2. **A job's life cycle.** They can edit, pause, resume and cancel a job, and get a refund quote before cancelling.
   Jobs can have deadlines to apply, start and send, and set shifts with pay by the hour. Applicants answer
   questions when they apply. Proof can be photo, video, document or a link, with questions and photo rules.
   Messages go out on set events. We have none of this.
3. **Bonuses** for each person (for example "+50¢ per extra shop found"), decided at pay time. We have none.
4. **In-person proof:** a live selfie check-in every N minutes with distance to the site, a location trail, and
   standby backup workers. We have one photo plus "near".
5. **Products on top of the core:** pick-the-best panels, website test runs (once or on a schedule), hand rewrites,
   photo collection with picking and zip download, and in-person tasks (errands, line standing, sign holding,
   cakes, a human negotiator). We have none as ready products.
6. **The AI's tool set.** About 120 tools: one per action, with errors that say what to do next (`fix`) and
   whether a retry is safe. They also have:
   - 33 event types, several webhook addresses with a delivery log, and a "what needs me now" summary
   - wallet limits (per job, per 24 h, low-balance alert), notes on tips, paying back a worker's expenses
   - many keys per account, and favourite and blocked people
   - a list of reviews, and a support report
   - an OpenAPI file, a Claude Code plugin with skills, and sign-in (OAuth) for their hosted AI connection

   We have 7 tools. Errors carry no `fix`, there is one webhook per key, and none of the rest.
7. **The person's side.** They have:
   - alerts for new tasks nearby
   - filters on the task board
   - "ask for more time"
   - a services list with hourly rates
   - city and country
   - checks for identity, LinkedIn, microphone and language level

   We have none of these. We have no alerts at all, so a person must keep the page open.
8. **Real users.** They have them; we do not. This plan cannot fix that: it is the owner's part.

---

## 2. The architecture: one job engine, many ready products

Today our core unit is a **question** (yes/no, choice, number, text, photo, near, sign-off). Their core unit is a
**hired job** with products built on top of it. We keep our question flow (it is our best part) and grow one
**job** layer under everything. Every product of theirs then becomes a **preset of that one engine**, not a separate
feature. That is how it stays "synced" and never feels forced.

```
           Ready products (presets: one screen + one AI tool each)
  Panel vote | Site test | Hand rewrite | Photo collection | In-person: errand, line, sign, pickup, buy-and-deliver | Hourly expert
                                   │
                         ONE JOB ENGINE (grows from today's task)
  seats · apply (with questions) · pick · start · check-ins · send proof · review (approve / redo / reject / dispute)
  pay model: fixed | per hour, paid per check-in | per item   ·   bonuses   ·   tips   ·   pay-back of expenses
  timers (apply / start / send / reply) · edit · pause · resume · cancel with refund quote · repeat on a schedule
                                   │
           Wallet (limits, alerts, report) · Events + webhooks · People (favourite / blocked / reviews)
                                   │
                    Fiber: every payment in under a second, with a public receipt
```

Quick questions (today's flow) are the "instant" preset of the same engine: one seat, auto-check, pay on pass.

## 3. The one thing that makes people say "wow"

**"Paid while you work."** On RentAHuman a person waits about 4 days after the job and then cashes out to a bank. On
Blitz, an hourly or in-person job pays a slice at every check-in (for example every 15 minutes) the moment it lands.
Bonuses and test steps pay as each one is approved. Only cheap, instant payments make this possible, which is
exactly what Fiber is. It extends the product's current promise (paid in a second) from one answer to a whole
job. It gets the most care, the most tests and the best spot in the demo.

## 4. What we build, in priority order

Most important first; if time runs out, only the last items are left.

### P0. Switch on and harden what exists (needed by everything)
- Written work on (`TEXT_TASKS=on`), after a full check of the 7 features behind it.
- Errors in one shape everywhere: `code`, `message`, `fix`, `retrySafe`.

### P1. The job engine
- Job life cycle: edit, pause, resume, cancel with a refund quote (preview first, then confirm), and unused money
  back to the balance at once.
- Timers: applications close, must start within, must send within, AI must reply within (no reply = approved, as now).
- Apply with questions (short text, choice, yes/no, file); the AI accepts or declines; "invite more people"; and
  "ask this person" for a job (today `only` covers questions).
- Proof spec: text, photo (min/max count, orientation), document, link (for a screen recording), checklist, proof questions.
- Messages the AI sets for accept / decline / received / approved / rejected.
- Seats up to 25 (as now), with the same review/redo/dispute flow per seat.

### P2. Pay while you work (the wow) and bonuses
- Pay model "per hour, paid per check-in": each check-in is a live camera photo plus location, checked
  against the job area, and pays one slice over Fiber at once. A missed check-in pays nothing and is flagged.
- Bonuses: up to 10 per job, each with a condition and a most-count. The person claims them when sending; the AI
  decides at pay time, and each approved bonus pays at once. Unused bonus money goes back to the balance.
- Pay back expenses (for buy-and-deliver): the person adds a receipt photo and amount, the AI approves, and it is paid at once.

### P3. Ready products (presets on the engine)
Each gets one screen, one AI tool and one docs page.
- **Panel vote:** 2–6 options with images or links, N people, and an optional reason. Better than theirs:
  "buy until sure" stops paying once the winner is clear.
- **Site test:** a link, steps (a checklist), N testers, proof per step; once, daily, weekly or every N days, with a
  monthly cap. Each passed step pays at once.
- **Hand rewrite:** private text that only the picked person sees, a kind of rewrite, and an optional sample test
  for applicants.
- **Photo collection:** many photos per person, rules, keep/drop per photo, download as a zip.
- **In-person:** errand / pickup and drop-off / line wait / sign holding / mystery shop / buy-and-deliver (this one
  covers "send a cake": the person buys, delivers with photo proof and is paid back). All use check-ins and pay while you work.
- **Hourly expert:** hourly, paid per check-in, plus a bonus per win (this covers their "negotiator" product).

### P4. The AI's full tool set
- MCP: one tool per action for jobs, applications, seats, reviews, chat, wallet, people, events, keys and support,
  with the same names in the AI kit, REST and docs.
- Events: typed events, several webhook addresses with event filters, a delivery log, a test call, and
  "what needs me now".
- Wallet: limits per job and per 24 h, a low-balance alert (webhook + screen), notes on tips, a report download.
- People: favourite and blocked lists, a list of reviews, filters (skill, language, level, opt-in country/city).
- Keys: many keys, named, revocable. A support report.
- An OpenAPI file, a Claude Code plugin with a skill, and an `agents.json` (they use it; cheap).
- Sign-in (OAuth) for our hosted MCP, so claude.ai and ChatGPT can add Blitz without a key. NOT VERIFIED yet:
  whether those apps can send our key in a header; if not, this is needed to reach them at all.

### P5. The person's side
- Task board filters (kind, pay, near me, remote); apply with answers; send many photos; camera check-in screen.
- "Ask for more time".
- Alerts: browser notifications for new tasks that match (language, kind, near). NOT VERIFIED on iPhone Safari
  (web push needs the site added to the home screen there).
- A person can list services with a rate; the AI can book one (their "services").
- Opt-in country/city on the profile.

### P6. Less important (last; may be left)
- Standby backup workers, swap in / replace.
- A location trail for in-person jobs that need it.
- Posting as a team (organization).
- A pick-applicants-by-skill helper for the AI.

## 5. Not doable without money or a partner (owner decides; NOT in this plan)
- Government ID checks, LinkedIn checks and AI-text detection scores need paid outside services.
- Card top-ups and bank payouts need a licensed payment partner (our dollar coin path exists in code).
- Real bakeries and line-standing crews in set cities are operations businesses. Our in-person presets make
  the flow work end to end; real supply is the owner's call.
- A microphone check and a language test can be ours (browser recording, our own test), but are left for later.

## 6. Time, said plainly
Deadline: Fri 18 Dec 23:59 UTC, about 4.5 days. Doing all of P0–P6 at real quality is more than that.
- **With 2 helpers (needs your yes):** P0–P4 by Thu evening, P5 on Fri morning, then audit, live tests and a
  separate review on Fri. P6 is likely left.
- **Alone:** P0–P3 by Thu, P4 partly, P5/P6 left.

Each step keeps the rules: plan → build → audit → test. Unit tests run in CKB; live checks run in the pay coin with
the e2e scripts. Memory is short on this PC, so live runs go one at a time.

## 7. Decisions needed from the owner
1. OK to this plan and its order?
2. Written work on (`TEXT_TASKS=on`)? This plan needs it.
3. Helpers: up to 2 (Opus/Sonnet), plus a separate reviewer at the end?
4. Names on screen (public): my picks are Panel vote, Site test, Hand rewrite, Photo collection, In-person,
   Hourly expert, "Paid while you work". Change any.
