# Plan: make Blitz feel as big as it is (8 Dec 2026)

Status: **APPROVED 8 Dec 2026.** Decisions:
- One-liner approved; the name stays **Blitz**.
- Front page leads with **eyes on the real world** and **native speaker / culture**.
- Design: 3 live mock-ups made; the owner first picked A (mission control), then switched to **C, Street / real world** (warm paper, polaroid field reports, a receipt that types itself, a red PAID stamp, round seal logo). Reference: `docs/design/home-street.html`. **Replaced on 8 December 2026** by the blue look in [DESIGN.md](DESIGN.md).
- **Photo-proof and location tasks: yes**, built in the order of section 6.

## 1. What is wrong today (your feedback, agreed)

- **The idea looks small.** "Answer a yes/no question for 0.3 CKB" reads like a survey app, not like a new kind of work.
- **The depth is hidden.** The hard parts (answer unlocks only when the money lands, 1-second pay, routing through our hub, watchtower, prepaid keys, checks) are real, but the site never shows them happening.
- **The look is generic.** Plain cards, plain type, nothing moves, no identity, no logo.
- **The examples are weak.** Several of our sample questions are things an AI can do itself, which undercuts the whole point.

## 2. The new idea, in one line

**Blitz is the human layer for AI agents: when an AI hits something only a person can do, Blitz puts a real person on it in seconds, anywhere in the world, and pays them within a second of the work being checked.**

### The one "wow" thing

**A live "human call", shown on the front page.** An AI agent, mid-task, gets stuck. You watch the request fly out on a live world map, a real person somewhere picks it up, the answer (with proof) comes back locked, the payment lands in under a second, and only then the answer unlocks for the AI. Real data from our own system, with the demo worker filling gaps (labelled).

This is the thing that gets the most care, the most testing and the best spot in the demo.

## 3. What AIs genuinely need a person for (research)

Rule for every example we show: **an AI, or another AI, cannot do it reliably by itself.** If a second AI could judge it, it does not go on the site.

| # | Kind of need | Why an AI cannot do it alone | Real examples we would show | Evidence |
|---|---|---|---|---|
| 1 | **Eyes on the real world** (ground truth) | An AI has no body and no live view. Web data is stale; it guesses and states guesses as facts. | "Is the pharmacy on Rua Augusta open right now? Photo of the door." · "What is the shelf price of 1 kg rice at this store today?" · "Is this street flooded?" · "Is there a queue at the passport office?" | Agent marketplaces (RentAHuman) say the top requests are photo checks, store-hour checks, price checks, in-person verification. Anthropic's Project Vend: the shop agent hallucinated a physical presence and lost money for lack of grounding. |
| 2 | **Native speaker and local culture** | LLM judges are biased and unreliable in low-resource languages; studies say they must be calibrated against native speakers. | "Does this Tamil ad sound natural or like a machine?" · "Is this Swahili translation polite enough for a customer?" · "Would this joke offend people in Indonesia?" | Microsoft Research (GPT-4 judges across 8 languages: biased to higher scores, needs native-speaker calibration); 2026 papers: multilingual LLM-as-judge is inconsistent, worst in low-resource languages. |
| 3 | **A human sign-off before an action that cannot be undone** | An agent should not be the only check on sending money, emailing a customer, deleting data or publishing. Companies require a human in the loop. | "The agent is about to email this refund note to an angry customer. Send as is?" · "Approve paying this 40 USD invoice?" · "Is this product photo OK to publish?" | HumanLayer (YC), gotoHuman, LangChain/n8n human-in-the-loop: gate `email_customer`, payments, production SQL behind a human. Today that human is the developer, on Slack. We give an on-demand human, any hour. |
| 4 | **Real human taste** (preference) | "Which one do people prefer" is a fact about people. Another AI's opinion is not a substitute; that is why labs pay for human preference data. | "Which of these 2 thumbnails would you click?" · "Which reply sounds more caring?" · "Is this checkout page confusing?" | Human preference data (RLHF) market ~USD 4 billion in 2025, growing ~18% a year (vendor estimate). |
| 5 | **Proof that a person is real or a place exists** | An AI cannot be a trusted witness. | "Is there really a shop at this address? Photo of the sign." · "Is this listing's photo the same building?" | Same marketplace data (in-person verification). |

Not on the list on purpose: solving CAPTCHAs or anything that helps an AI pretend to be human, deceive, or break a site's rules.

## 4. What changes in the product

Keep everything that already works (1-second pay, fair swap, checks, prepaid keys, own-node option). Add:

1. **New task kinds** for the needs above:
   - **Photo proof**: the person answers (yes/no, choice or number, as now) AND attaches a photo. The AI receives the structured answer plus the photo. (Safety rule stays: no free text from workers reaches the AI.)
   - **Near a place**: a task can ask for someone near a location; the worker's phone shares an approximate position only for that task.
   - **Language**: a task can ask for a native speaker of a language; workers say which languages they speak.
   - **Sign-off**: approve / reject an action the AI shows (text or image), with a deadline in seconds.
2. **Real pay levels**: cents for a quick judgment, up to a few dollars for a photo trip. Higher trust unlocks better-paid kinds (this also closes PRD feature 5).
3. **Checks for the new kinds**: photo tasks go to 2 people when it matters, plus photo freshness checks; sign-offs can ask 1 or 3 people.
4. **Example AI agents** the judges can run in one click, one per need (e.g. "travel agent checks a pharmacy is open", "support agent gets a refund email approved", "ad agent asks 3 Tamil speakers").

## 5. The new site

- **Front page tells the story in 10 seconds:** the live map / human call at the top, then the 5 needs with real examples, then "how the money and the answer swap", then numbers (people online, paid today, median pay time).
- **Look and feel:** a bold identity with motion (see question 3 below for the direction), a new logo, real-time movement wherever something real happens (payments, answers, people coming online). Mobile first, since most workers are on phones.
- **Show the depth:** a short visual "what just happened" under every payment: request → person → locked answer → payment → unlock, with the real timings.
- Process: design directions as live mock-ups first (you pick), then build. Tools: gstack /design-consultation and /design-shotgun.

## 6. Order of work (most important first)

1. Concept words + use-case examples everywhere (cheap, biggest change in how it reads).
2. New design + logo + front page with the live human call (the wow).
3. Sign-off and native-speaker task kinds (no new hardware needed; fit the current answer types).
4. Photo-proof and near-a-place task kinds (needs camera + location on phones; most new risk).
5. Pay levels and trust unlocks.
6. One-click example agents for judges.

If time runs out, 5 and 6 are left, then 4.

## 7. Honest limits

- Still test money on CKB testnet.
- Photo and location tasks need a phone; phones are NOT VERIFIED yet.
- Photo checks catch reused or old photos, not every fake.
- Usage numbers on the site will be small and real; we will not invent them.

## 8. Decisions needed from you

1. Is the new one-liner right ("the human layer for AI agents")? Keep the name Blitz?
2. Which of the 5 needs do we lead with on the front page?
3. Design direction (you said "action aesthetic"; options in my message).
4. OK to add photo-proof and location tasks (bigger build, phones needed), or start with sign-off + language only?

Sources: builtin.com/articles/what-is-rentahuman · forbes.com (Rentahuman.ai, 5 Feb 2026) · the-decoder.com (platform lets AI agents pay humans) · microsoft.com/en-us/research (LLM evaluators for multilingual evaluation) · arxiv.org/abs/2505.12201 · arxiv.org/abs/2607.14480 · ycombinator.com/companies/humanlayer · docs.langchain.com human-in-the-loop · credenceresearch.com RLHF data services market · Project Vend write-up (deeplearningdispatch.substack.com).
