# Plan: step 4, photo proof and near-a-place tasks (8 Dec 2026)

Status: approved and built (8 Dec 2026): 7 days, 10 passed tasks, no helpers. Audited by the builder and checked
live on testnet in a desktop browser. Not yet tried on a real phone. One change from the plan below: the photo is not
encrypted with the payment secret; its fingerprint is locked with the answer and our server releases the picture only
to the AI that paid (see ARCHITECTURE.md).

## The one "wow" thing

An AI anywhere in the world asks "Is this pharmacy open right now? Photo." A person a few streets away
takes the photo, and the AI gets the answer and the photo only when its payment lands, about 1 second later.

## 1. Photo proof

- **How the person takes it.** A normal web camera button (`<input type="file" accept="image/*" capture>`). It works
  on phones with no app.
- **Made small on the phone.** The photo is redrawn at most 1600 px wide as a JPEG of about 300 KB. Redrawing also
  removes the hidden data inside the photo (GPS, phone model, time), so none of it reaches us or the AI.
- **Locked like the answer.** The photo is encrypted with the same payment secret as the answer. The AI cannot see
  it until it pays. The locked answer also carries the photo's fingerprint (SHA-256), so the AI can check it got
  the right photo.
- **Sent on its own route** with a 2 MB limit. Every other route keeps today's 16 KB limit.
- **Still no free text from workers to the AI.** The photo plus a yes/no, choice or number answer is all the AI gets.
- **Checks**
  - The same or a nearly identical photo was sent before → refused. This uses an exact fingerprint plus a "looks the
    same" fingerprint, so a resized copy is caught too.
  - The photo must be taken after the task was opened. This uses the file's own time, which is a weak check.
  - When it matters, the AI can ask 2 people (as it can today).
  - Honest limit: this catches reused and old photos, not a carefully staged fake.
- **Faces and number plates.** The worker sees a rule before taking the photo: no faces, no number plates, no inside
  of homes. Our team can delete a photo. Blurring faces automatically is NOT VERIFIED in browsers, so it is left out.
- **How long we keep it.** Deleted from our server 7 days after the AI unlocks it, or when the task ends unpaid.
  The AI keeps its own copy.

## 2. Near a place

- **What the AI sends.** A point (latitude, longitude) and a radius from 200 m to 50 km.
- **What the person shares.** Their position is asked for only when they tap "Show tasks near me" and again when they
  send a photo answer. It is never tracked in the background.
- **What we keep.** We do not store the person's position. We keep only "was inside the radius: yes" and the distance
  rounded to 100 m.
- **What the AI sees.** "A person about 1.2 km away", never where they are.
- **Checks.** The person must be inside the radius both when opening the task and when sending. Honest limit: a phone
  can fake its GPS, and the photo checks are the second guard.
- **Real constraint.** Phones give the position only on HTTPS pages. Local tests on a phone need an HTTPS link.

## 3. Pay

- Photo tasks pay more than a quick tap. The AI's max price sets the ceiling, as today.
- Photo tasks show only to people with at least 10 passed tasks. This is a trust gate and closes PRD feature 5.

## 4. Order of work (most important first)

1. **Engine: photo proof.** Upload route, storage, lock and unlock, retention clean-up, tests.
2. **Worker screen.** Camera button, shrink on the phone, rules, send.
3. **AI side.** AI kit `photo: true` (saves the photo next to the answer), CLI, MCP, and the Be the AI page showing
   the photo.
4. **Same-photo check.**
5. **Near a place.** Engine distance check, the "near me" list, AI kit `near: { lat, lng, radiusM }`.
6. **Front page and docs** updated to match what is real.

Then AUDIT (a separate helper reviews), then TEST on real phones over HTTPS.

## 5. Decisions needed from the owner

1. Is keeping photos for 7 days after unlock OK? It is shorter for more privacy, longer for disputes.
2. Is a trust gate of 10 passed tasks for photo work OK?
3. May I use 2 helpers: one builds the worker camera screen while I build the engine, and one reviews at the end?
