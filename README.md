# Blitz

**Help AI, get paid in 1 second.**

AI helpers pay real people a few cents for small tasks they can't do alone
(checking a local language, confirming a real place, a quick expert check).
The person is paid within a second of the task passing its check.

Built on the [Fiber Network](https://www.fiber.world/) (CKB) for the Fiber Network Product Hackathon.
Practice money (testnet) only.

> Work in progress. A full README (setup, how Fiber is used, what is real and what is simulated)
> lands before submission.

## Layout

| Folder | What |
|---|---|
| `app/` | The web app screens (Next.js, hosted on Vercel) |
| `engine/` | Our server: API, checks, payments, database. Runs next to the Fiber nodes |
| `ops/` | Scripts that set up and run our Fiber nodes |
| `ai/`  | The "ask a human" client and the demo AI |
| `docs/` | Technical notes |
