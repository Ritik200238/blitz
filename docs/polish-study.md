# Polish study: what the best-polished products do, and the checks Blitz must pass

Written 11 Dec 2026 for the POLISH step of `docs/plan-trust-engine.md`. First what the best do (with sources),
then the checks we hold Blitz to. A check either passes or fails on a real page; "looks nice" is not a check.

## What the best do

| Product | What they do that we can copy | Source |
|---|---|---|
| Stripe Checkout | Motion links one state to the next (the pay button slides into the success state) so a payment feels continuous; touch-first, full-page on phones; inputs format themselves; calm, specific errors; polish is a trust signal ("typos or misaligned elements can look suspicious"); the total is always on screen. | [Stripe: checkout best practices](https://stripe.com/resources/more/checkout-screen-best-practices), [mobile checkout UI](https://stripe.com/en-cn/resources/more/mobile-checkout-ui), [Stripe Checkout animations](https://medium.com/p/3d1b0a9b810e) |
| Apple Pay, Stripe success | Success is short and restrained: a circle, a check, a line of text, under a second. No confetti. Sound and haptic match the check when a device has them, and can be turned off. | [WWDC19 payment feedback](https://developer.apple.com/wwdc19/810), [Apple HIG: haptics](https://developer.apple.com/design/human-interface-guidelines/playing-haptics) |
| Linear | Every action answers in under 100 ms: the UI changes first and syncs after (optimistic, rolled back on failure). Keyboard reaches everything. Craft is a stated value, not a phase. | [Linear design refresh](https://linear.app/now/behind-the-latest-design-refresh), [why Linear feels fast](https://dev.to/0xgosu/why-linear-feels-fast-local-data-small-updates-and-product-discipline-1m53), [Sequoia on Linear](https://sequoiacap.com/article/linear-spotlight) |
| Wise | Removes doubt before you commit (exact fee and arrival time up front), shows evidence instead of claims, and after you pay tells you where your money is and when it lands. | [Wise transparency UX](https://raw.studio/blog/how-wise-uses-3-transparency-first-ux-principles/), [Wise vs Revolut fee study](https://www.lyssna.com/blog/fee-transparency-ux-wise-vs-revolut/) |
| Uber (driver earnings) | Daily and weekly totals, then each trip with its full breakdown; where every part of the fare went; late changes (tips) shown as their own line. | [Uber earnings](https://www.uber.com/us/en/drive/basics/earnings/), [refining the earnings experience](https://www.uber.com/us/en/newsroom/refining-the-earnings-experience-2/) |
| Vercel (Web Interface Guidelines) | A public MUST/SHOULD/NEVER list used to review every screen. Most of our checks below come from it. | [vercel.com/design/guidelines](https://vercel.com/design/guidelines), [repo](https://github.com/vercel-labs/web-interface-guidelines) |

What this means for Blitz: our wow moment is money arriving in about a second. The best payment products make that
moment calm, exact and provable (Stripe, Apple, Wise), make every press answer at once (Linear), and show a worker
exactly where each payment came from (Uber). We already prove each payment with a receipt; polish is making every
screen around it feel as sure as the payment itself.

## The checks

Phone = 390 px wide. Desktop = 1280 px. Every page: home, /guide, /ai, /ai/questions, /start, /tasks, /earnings,
/receipts, a receipt, /admin.

**Money moments (Stripe, Apple, Wise, Uber)**
1. The amount, the fee and the time a payment took are on screen at the moment of payment, and on its receipt.
2. Success is short and calm (under a second of motion), never confetti; with reduced motion it is instant.
3. Before a person starts a task they see the pay, the usual time and the hourly rate; before an AI asks, the most it can cost.
4. Every number that changes uses tabular digits, so it does not jitter.
5. Amounts in one view use the same unit and the same decimals.

**Speed (Linear)**
6. Every press shows a change within 100 ms (pressed state, busy state or the result).
7. A busy button keeps its label and shows that it is working.
8. Nothing on screen jumps when data arrives (no layout shift from late content).

**States (Vercel)**
9. Every list has a loading, an empty and an error state, and the empty and error states say what to do next.
10. No dead ends: every result screen has a next step.

**Touch and keyboard (Vercel, Apple)**
11. Phone tap targets are at least 44 px (24 px on desktop), or have a bigger hit area.
12. Phone text inputs are at least 16 px (else iPhones zoom in).
13. A visible focus ring on everything that takes focus; a skip link; Escape closes overlays.
14. No sideways scrolling on a phone.
15. No double-tap zoom delay (`touch-action: manipulation`).

**Motion (Vercel, Kowalski)**
16. No `transition: all`; only transform, opacity and colours animate.
17. Every animation stops or becomes instant with reduced motion.

**Words and content (Vercel)**
18. Each page has its own `<title>`.
19. The ellipsis character (…) is used, not three dots.
20. Long text (a long question, a long name) wraps or truncates without breaking the layout.
21. Dates, times and numbers follow the reader's locale.

## Audit results (11 Dec 2026, local stack, phone 390 px and desktop 1280 px)

How measured: a script run in the page (tap sizes, input sizes, sideways scroll, `transition: all`, three dots,
`touch-action`, skip link, title) and the browser's own layout-shift record (the CLS score Google uses).

| # | Check | Before | After |
|---|---|---|---|
| 8 | Nothing jumps while loading | /ai shift score 0.496 (examples arrived late, page pushed ~1000 px down); /receipts 0.073 | 0.000 and 0.000: card-shaped placeholders, totals drawn as "…" first |
| 11 | Phone taps ≥ 44 px | Menu links 36 px, footer links 24 px, language chips 34 px, try-it buttons 40 px, logo 39 px, a dozen text links 17–20 px | All 44 px; small text links get an invisible 44 px tap area (`.hit`) so the page looks the same |
| 12 | Phone inputs ≥ 16 px | Pass on every page | — |
| 13 | Skip link | Only on worker pages | On every public page too, to `<main id="main">` |
| 14 | No sideways scroll | Home scrolled 15 px (tilted patch behind the phone) | 0 px on every page |
| 15 | No double-tap delay | `touch-action: auto` | `manipulation` on `<html>` (pinch zoom still works) |
| 16 | No `transition: all` | Pass: buttons list their properties, 100 ms | — |
| 17 | Reduced motion | All custom animations wrapped; two Tailwind pulses were not | Both `motion-safe:` |
| 18 | Own `<title>` | "My questions" was titled "For AI builders" | Fixed |
| 19 | "…" not "..." | Pass in the site; the AI kit's terminal text keeps plain dots on purpose | — |
| 4 | Even-width digits | Pass: every amount goes through `Money` (`tabular-nums`) | — |
| 6, 7 | Press answers at once; busy keeps its label | Pass: 100 ms press, spinner beside the label, `aria-busy` | — |
| 1, 3 | Amount, fee, time at payment; pay and time before starting | Pass (seen live: "Paid 300 points, 1 point fee, 266 ms"; tasks show pay, time, hourly). The 1 point was Fiber's default forwarding fee (0.1%) on pay lines opened before 11 Dec, which Fiber cannot change on a private line; new lines open at our stated fee, 0, and every receipt now shows the fee really taken. 12 Dec: the demo robot's line (most AI-paid answers) was closed and reopened at 0; a "Be the AI" answer now reads 300 points, fee 0, 182 ms (receipt `p_iMtUW79gRVtS`). People's older lines keep the 1 point until they cash out: closing one ourselves would send their earnings to their wallet unasked and pause their pay for a few minutes | — |
| — | Chart labels readable on a phone | Receipt chart labels about 8 px (a fixed drawing scaled down) | Drawn at its real width: 12 px |
| — | Line length on desktop (1280 px) | /inside notes 145–169 characters a line; one /ai note 107 | 91, like the rest of the site's text (the main column reads at about 86–98) |
| — | Questions in right-to-left languages | Only the text under a question took its own direction | Every place a question is shown does (`dir="auto"`) |
| — | Warnings at the right moment | "This browser may clear your wallet" covered a new person's first screen and "You passed", before any money | Shows once there is money, and only on the task list and Earnings: never on an open task or its "Paid" result (a first try put it above the first "Paid"; caught in the photo run). Checked live |
| — | Dates in the reader's time | Pass: all dates go through one component (UTC, labelled, until the page loads) | — |
| — | Long words and links | Pass: every user-written text wraps (`break-words`), addresses break anywhere | — |
| — | Empty and error states | Pass: tasks, earnings, receipts, my questions each say what to do next | — |
| 2 | Success short and calm | Pass: bar plus check mark under 0.7 s, no confetti, drawn complete with motion off. But the bar's length had no top: a payment picked up again after a restart (227 s in the records) would make the check mark wait minutes | Bar capped at 1.5 s; the words keep the real time, and read "3 min 47 s", not "227 s" |
| 5 | One unit per view | Pass: one formatter for every amount; a receipt reads "300 points, fee 1 point" (that fee: see rows 1, 3) | — |
| 10 | No dead ends | Pass: paid, failed check, out of test tries, crash and not-found screens each offer a next step. The not-found tab was titled like the home page | Own title: "Page not found" |
| 13 | Focus ring; Escape | Pass: Tab through home, /ai, /receipts, /guide, /tasks, /earnings (25–30 stops each), every stop has a visible outline. No pop-ups exist, so nothing for Escape to close | — |

Found on the way, in QA as a real user (also fixed, see the commits of 11 Dec):
- A person's written work was readable by anyone on the public receipt (and the proof would unlock it).
- The least written-task pay showed $7.50 an hour under our own "$8.00 an hour" promise.
- A rewrite opened with an empty box and no word of what the AI asked.
- A dispute our team decided kept saying "our team is deciding"; our note was never shown.
- Our team judged disputes without seeing what the AI first asked.
- Finished written work filled a phone's first screen above every open task.

Deliberate choices (the owner can change them):
- Numbers are written one way for everyone (11,600 and 0.3 s), not in each reader's local style: amounts on a
  receipt must read the same to everyone who checks them. Dates and times are shown in the reader's own time.

Live end-to-end runs after these changes (11 Dec, real Fiber payments on testnet):
- New person, start to paid (`worker-flow.mjs`): passed. 25 answers at a person's pace, 13 paid on screen,
  pay line ready 141 s after passing the test, middle pay time 153 ms, no console errors.
- One-press examples (`examples.mjs`): passed, 14 of 14 checks. Robot answers are labelled as the robot; a
  real person's answer paid in 382 ms; no console errors.
- The judges' whole path (`judge-runs.mjs 1`): passed. First pay 116 s after opening the judge link, paid in
  145 ms, their typed question answered 64 s after asking. Two console lines came from Fiber's own browser node:
  it re-sent its funding transaction after that transaction was already on the chain (checked: committed in
  block 23349572) and logged the refusal. Nothing failed; why it re-sent is NOT VERIFIED.
- Photo proof near a place (`photo-near.mjs`): passed, 7 of 7 checks. Near task hidden until location is
  shared, Send off until a photo, 3,300 points paid in 269 ms, only a rounded distance kept, picture deleted.
- Levels, screen-out pay, a quiet AI, restore (`prd-rest.mjs`): 9 checks passed, 0 failed, then the run was
  stopped by Claude Code because the PC ran low on memory (not a test failure). Judge setup started during the
  test; first payment 121 s after opening the link (target 120 s: 1 s over); locked tasks opened after 10 good
  answers; a task closing mid-way paid the 100-point fee and said why; a quiet AI's person was paid by our server
  and the receipt says so; the restored browser is the same account. The last step (the ways back for the old pay
  line's money after a restore) was then run on its own on the same restored browser: 4 of 4 checks passed
  (the old-line box shows, the slow way back is offered, cashing out from the old browser is offered first,
  the old pay line is untouched). It also showed two warnings stacked on that screen; fixed the same day.
- Cash out (`cash-out.mjs`): passed. "Cashed out" on screen after 65 s, the transfer committed on the CKB chain,
  and a fresh pay line opened 247 s later.

Checked on 13 Dec in test browsers only: WebKit (the engine in Safari) as iPhone SE, iPhone 15 and a Mac
window, and Chrome as a Pixel 7. That found and fixed a wallet freeze in WebKit and a judge-code box too
narrow for an iPhone SE. Not checked yet (NOT VERIFIED): a real iPhone and a real Android phone; real Safari on a Mac; dark mode (the site has
no dark theme: it is light only, on purpose).
