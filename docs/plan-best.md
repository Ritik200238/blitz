# Plan: the best version of Blitz

Status: approved; being built in the order under "Build order".

## The goal

> Any AI that needs a person makes one call. The right person is reached, answers, and is paid over Fiber. The AI
> gets an honest result.

## The finding

Blitz already has the breadth: questions, photo, near a place, approve-before-acting, written work, jobs, pay by
the hour, panel votes, webhooks, MCP. More features will not bring product-market fit. What is missing is what makes
the existing ones usable by a real buyer with real workers.

| # | Gap | Evidence |
|---|---|---|
| 1 | Nobody can use it: it runs on one machine | README, "What is real" |
| 2 | A person is reached only while the page is open. There is no push; with nobody online a demo robot answers | `task-filters.tsx` (browser notification from an open tab), no service worker |
| 3 | Approve-before-acting goes to strangers. A business wants its own people, and strangers see the context | `parseAskReq`: `only` takes public directory handles; there are no private groups |
| 4 | An honest person who disagrees with the majority is not paid, which rewards copying | `settleConfidence`, `settleAgreement` in `accounts/tasks.ts` |
| 5 | Every new wallet is sent 163 to 250 CKB it keeps, plus a 250 CKB pay line. On mainnet this is a faucet for bots | `config.ts`, `flows/onboarding.ts` |
| 6 | Growth is capped: 40 new workers a day, pay lines open one at a time | `config.ts`, `openNext()` |
| 7 | No screening of what is asked | no check beyond characters and length |
| 8 | Weak crowds report about 3 points more confidence than is real; votes are assumed independent | README, `checks/confidence.ts` |
| 9 | Every paid question and its answer is listed publicly, a buyer's private ones included | `routes/public.ts` `/receipts` |

Gap 7 matters: a study of 303 tasks on RentAHuman found seven simple rules flag 17% as abuse (account creation,
one-time codes, referral fraud, spying on places). <https://arxiv.org/html/2602.19514v1>

## What we must stop claiming

"Buy until sure" is not new. Toloka calls it dynamic overlap (our own code comments say so), and Appen sells the
same. Our difference is narrower: an agent calls it per question, each person is paid in seconds, the payment unlocks
the answer, and a miss is said plainly.

## The wedge

**"Ask a native speaker" for people who build AI products.** Is this translation, reply or slogan natural and
polite in this language?

- Another AI judges it badly, above all in less-served languages.
- It takes seconds, needs no travel or photos, and waiting a few minutes is acceptable.
- Buyers already spend on human judgment, at far larger scale than cents.

Every other need stays, through the same call. It is not on the front page.

Honest limit: nobody has measured recurring demand from agents for cheap human tasks. This wedge is the best-supported
guess, not a proven market.

## The flow

```
Agent: ask_human(question, language, pool, need, budget)
  -> screened (abuse rules)
  -> pool: my people | my people, then the crowd | the crowd
  -> reached: push or Telegram message with a link
  -> page opens, wallet starts, pay and time shown
  -> answer + one line why
  -> checked (hidden checks, speed, independence)
  -> every valid answer paid over Fiber, unlocked for the AI
  -> result: answer or split, reasons, cost, age of the answer, receipt
```

## The work, in order

Each step is done only when its test passes with real payments.

**1. Live.** Host the site, engine and hub over WSS, watchtower on its own machine, real Android and iPhone.
Done when: a stranger on a phone goes from link to first pay, ten times in a row.

**2. Reach people.** Web push and a Telegram bot, per language. An "on call" switch.
Then the Fiber-only idea: a buyer who wants an answer now pays small standby slices to people on call, the same way
check-ins are paid today.
Done when: median time to a real person's answer is under 60 s and 9 in 10 are under 5 minutes.

**3. My people.** A private group joined by invite link; `pool` on the ask call; sign-offs default to my people and
never reach strangers unless the buyer says so. Private context stays in the group.
Done when: a test proves a stranger can never see or answer a group question.

**4. Fair and honest answers.**
- Pay every valid answer, not only the winning side. Budgets and previews already work on a maximum.
- Facts get a confidence. Taste gets the split and the reasons, never a percentage.
- Count answers from one device or network as one vote (flag, do not block: people share networks).
- Measure real accuracy against reported confidence and publish it.
Done when: reported confidence is within 2 points of real accuracy on known-answer questions.

**5. Safety.** Abuse rules before a question is shown, a report button, a review queue.
Done when: a written set of bad requests is all refused and a set of normal ones all passes.

**6. Economics that survive bots.** No coins or pay line until a person has passed a set number of hidden checks,
except for invited people. Open pay lines in parallel. Remove the daily cap once the gate works.
Done when: a script making 100 wallets gets no coins, and 20 real sign-ups at once are all paid.

**7. Builders in one minute.** One install command, one `check_wording` tool, a drop-in approval step for agent
frameworks, a free test key that says when a robot answered.
Done when: an outside builder asks their first real question without help.

## Spikes before committing

| Question | Why | State |
|---|---|---|
| Does the Fiber wallet run in Telegram's in-app browser? | Decides whether the bot can open the answer page directly | NOT VERIFIED |
| Web push on real phones | Step 2 depends on it | NOT VERIFIED |
| Hosted LSP: can a payment wait for a wallet that just closed? | Removes "keep the page open" | Documented, only in v0.11.0 release candidates, devnet and testnet |
| Hosted LSP: does it lower the CKB needed per person? | Step 6 | NOT VERIFIED |

## Signs of product-market fit

- Five outside builders who ask again the next week, unprompted.
- 95% or more of real questions answered by a person, not the robot.
- 4 in 10 workers return within a week.
- Fewer than 1 in 10 questions end without a result.

These bars are proposed, not taken from any source.

## From the competitor research

| Its advice | Blitz today |
|---|---|
| Spending cap, honest inconclusive result, safe retries, receipts | Built |
| Start with A/B wording checks | Built as a type; becomes the front page here |
| Pay a valid minority answer | Missing (step 4); panel votes already do |
| Audience filters | Language and near a place built; country only in the directory |
| Appeals | Written work only |
| Show people available and time to first answer | Built |

## What was not checked

Neither Blitz nor any competitor was run for this plan. Not read in full: written work, jobs, refunds and the browser
wallet. Legal, tax and money rules for paying people were not researched.

## Build order

Each item: code, unit tests for the good and the bad case, type check. Then the live run.

1. **Screening.** `flows/screen.ts`: rules for one-time codes and passwords, account creation, identity documents,
   paid follows, likes and reviews, referral and deposit requests, watching people, captchas. The question and job
   instructions are screened against all rules; `context` and options hold the text being judged, so only requests
   for the worker's own secrets apply there. Workers can report a task; three reporters hide it for our team.
2. **Private receipts.** `public` on the ask call: on for free test keys and our own tasks, off for real keys and for
   any private group. A private receipt shows amount, time and payment hash only.
3. **My people.** Invite codes, members, `pool: mine | mine_then_crowd | crowd`. A sign-off from a real key with no
   group must say `pool: "crowd"` to reach strangers.
4. **Pay every valid answer.** The result still says which answer won.
5. **Alerts.** Web push and a Telegram bot: a task that fits you, and you are not on the page.
6. **Bot gate.** Coins and a pay line only after passed checks (judges and invited members of a real key excepted).
7. **Live run** on testnet, phone screens, then the server setup.

## Where it stands

| Step | State |
|---|---|
| Screening, reports, private receipts, your own group | Built, unit tested, run live on testnet with two people |
| Alerts (browser and Telegram) | Built and unit tested. Delivery to a real browser or bot NOT VERIFIED |
| Bot limits | Built. Holding coins until hidden checks pass is off by default (`COINS_AFTER_CHECKS`) |
| Pay every valid answer | Not built: waits for the owner's yes, because it changes what buyers pay |
| Parallel pay lines, the 40-a-day limit | Not changed |
| Phones | New-person flow passed in Pixel 7 and iPhone 15 emulation. No real phone |
| Live on a server | Not done: needs a server and a domain |
| Real users | Cannot be built |

Needs from the owner: a server and domain, a Telegram bot token, a real phone, and the pay decision.
