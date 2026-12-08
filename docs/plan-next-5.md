# Plan: the next 5 build items (2026-12-08)

Order of work: PLAN → BUILD → AUDIT → TEST. This file is the PLAN. Building happens in the order
below (most important first). No live testing until all of it is built and audited.

## 1. Phones (Android Chrome)

Build only; the real-phone test is in the TEST phase.

- **Keep the wallet safe on the phone.** Ask the browser to keep our storage
  (`navigator.storage.persist()`). Without it, Android may delete the wallet's keys when the phone
  is low on space. If the browser says no, tell the worker plainly and show "cash out often".
- **Come back to life after the phone sleeps.** Android freezes background tabs. When the page is
  shown again (`visibilitychange`), check the wallet still answers and reconnect to the hub at once,
  instead of waiting for the next timer.
- **Low-memory phones.** If the phone reports under 2 GB of memory (`navigator.deviceMemory`),
  warn before starting the wallet, and start it anyway if the worker wants.
- **Clear "this phone can't run it" screen.** Say why in plain words (not a secure page, browser
  too old, iPhone browser limits) and what to do.
- **Screens fit a 360 px wide phone.** Go through every worker screen: no sideways scrolling, tap
  targets at least 44 px, keyboard does not hide the answer buttons.
- **Phone test helper for later.** A script that gives the dev server a secure (https) phone link,
  needed because the wallet only runs on secure pages. Used only in the TEST phase.

## 2. AI builders pay with just a key and a prepaid budget

Today an AI must run its own Fiber node and pay each worker itself ("no trust needed"). That stays.
New, second way:

- An AI key can be **prepaid**: it has a balance in the pay coin.
- **Top up by paying one Fiber invoice** from any Fiber wallet (our hub makes the invoice; when it is
  paid, the balance goes up). The admin can also add test balance by hand.
- When a prepaid AI asks, the price is **held** from its balance. When an answer passes, **our hub
  pays the worker** (the same way judges' questions are paid now) and the hold becomes spent. If no
  one answers, the hold is released.
- The answer comes back directly (HTTP 200), no 402 step, no node needed.
- The AI kit (`ai/`) works without `AI_RPC_URL`: just `BLITZ_API_KEY`. The command line, the MCP
  tool and the service all say which way is used and what the balance is.
- Docs say plainly what the trade is: prepaid is easier, but you trust our server with the balance
  and with the answer; your own node needs no trust.
- Not enough balance: a clear refusal with how to top up.

## 3. Answer-speed estimate

- Before and when an AI asks, show **how many people are online now** and **the usual answer
  time** for that kind of question (middle value over the last 24 hours, from real answers).
- Shown in: the ask reply (new field), a public `GET /api/ask/estimate`, the AI command line and
  MCP tool, the "Be the AI" page, and the front page.
- When there is too little data, say "not enough answers yet" instead of guessing.

## 4. Worker's hourly pay on every receipt

- Each receipt shows **"about $X per hour for this task"**, from what the task paid and how long the
  worker actually took, next to the minimum hourly we aim for.
- Honest wording: it is for this one task; in a test coin it says "at the test price".

## 5. Share link and sign-up funnel

- **Share link:** each worker gets a personal invite link and a "Share" button (the phone's own
  share sheet on phones, copy link elsewhere). A receipt can be shared too (the public receipt page
  already exists); it gets a proper preview card.
- **Funnel in the Inside view:** how many people got to each step: opened the site → wallet made →
  passed the test → starting coins → pay line → first pay. Count and percent at each step, the usual
  time between steps, and the same split by invite link.
- Privacy: visits are counted, no IP or personal data stored.

## Then

- **AUDIT:** a separate review helper (Opus or Sonnet, never Fable; I ask you before starting it)
  checks everything above was built, correct and efficient. I fix what it finds.
- **TEST:** real Android phone, prepaid AI live on testnet, the funnel with real visits.
