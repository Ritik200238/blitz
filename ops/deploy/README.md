# Putting Blitz on a server

**NOT TESTED on a real server.** Everything here follows the Fiber docs and our own scripts, which
were run on one Windows PC and on Ubuntu under WSL2. Nothing in this folder has been run on a rented
server with a real domain yet. Check every step as you go.

## The shape

```
 browser ──https──> Vercel (app/, the screens) ──https──> api.<domain>  ─┐
    │                                                                    │ Nginx on the server, port 443
    └──────────wss────> <domain> (hub P2P)  and  <domain>/watch (door) ──┘
                                                                          │
   server: engine 8460 · hub 8427/8428 · watch 8437/8438 · door 8439 · ai 8447/8448
           demo 8487/8488 · CKB RPC cache 8409 · demo AI program 8450   (all on 127.0.0.1)
```

Only Nginx listens on the internet (ports 80 and 443). Every other part listens on 127.0.0.1.

## What you need

- A Linux server that stays on (x86_64 or aarch64), with Node.js 22.6 or newer.
- One domain with two A records pointing at the server: `<domain>` (the hub) and `api.<domain>`
  (the engine). One certificate covering both, e.g. `certbot certonly --standalone -d <domain> -d api.<domain>`.
- Nginx built with the stream modules (see Fiber's [node over WSS guide](https://github.com/nervosnetwork/fiber/blob/v0.10.1/docs/fiber-node-wss.md)).
- Practice coins (CKB testnet) for the funding wallet, from the faucet.

## Steps

1. **Copy the project** to `/opt/blitz` and make a user for it: `useradd -r -m blitz`, then
   `chown -R blitz /opt/blitz`. Run `npm ci` in `ops/`, `engine/` and `ai/`.
2. **Make the nodes**, as the `blitz` user, in `ops/`:
   `node setup-nodes.mjs --hub-domain=<domain>`. This downloads fnn v0.10.1, checks its SHA-256,
   makes the hub, watch, ai and demo nodes, and writes the hub's `/dns4/<domain>/tcp/443/wss` address.
3. **Settings.** Add `WATCH_DOOR_PUBLIC_URL=wss://<domain>/watch` to `ops/.env`. Then start the nodes
   once by hand (`node start-nodes.mjs`) and run `node write-env.mjs`: it writes `engine/.env` from
   what the nodes report, including the shared `ENGINE_PROXY_SECRET`, a new `ADMIN_PASSWORD`, and
   `FUNDING_PRIVATE_KEY` from `ops/.env`. Make the demo AI's key
   (`cd engine && npx tsx src/flows/ask.ts new-client "Demo AI" --demo`) and put it in `ai/.env` as
   `BLITZ_API_KEY=...` (see `ai/README.md`, Settings). Stop the nodes again (`node stop-nodes.mjs`)
   before handing over to systemd.
4. **The node password for systemd.** Create `/etc/blitz/fnn.env`, mode 600, owner `blitz`, holding
   one line copied from `ops/.env`: `FIBER_SECRET_KEY_PASSWORD=...`.
5. **Fund and open the AI's pay line** as in `ops/README.md` (`fund.mjs`, `open-ai-channel.mjs`).
   Then load the starter questions, or new people find an empty task list:
   `cd ../engine && npx tsx src/seed/run.ts` (as the `blitz` user; safe to run again after every update).
6. **Turn on safe writes for the hub.** In `ops/nodes/hub/config.yml` set `store_sync_writes: true`.
   The Fiber config says a node that holds others' money should; our speed numbers were measured
   with it off, so measure again.
7. **Nginx.** Use `ops/nginx/fiber-wss.conf`. Replace `fiber.example.com`, `api.example.com` and the
   certificate paths. `nginx -t`, then reload.
8. **Start at boot.** Copy `ops/deploy/systemd/*` to `/etc/systemd/system/`, then:

   ```
   systemctl daemon-reload
   systemctl enable --now blitz.target
   systemctl status 'blitz-*'
   journalctl -u blitz-engine -f
   ```

   Order: CKB cache → nodes → door and engine → demo AI program and demo worker.
   The units run each part in the foreground; do not also use `start-nodes.mjs`.

## The screens on Vercel

Project root: `app/`. Environment variables (Production):

| Name | Value |
| --- | --- |
| `ENGINE_URL` | `https://api.<domain>` (no trailing slash, no `/api`) |
| `ENGINE_PROXY_SECRET` | the same value as in the server's `engine/.env` |
| `NEXT_PUBLIC_PAY_COIN` | the server's `PAY_COIN` (`ckb`, `rusd` or `cwbtc`). Read when the site is built: leave it out and the screens say CKB while the server pays something else |

Do **not** set `NEXT_PUBLIC_ALLOW_FAKE_WALLET` there. The pages send the headers the browser wallet
needs (cross-origin isolation) from `app/next.config.mjs`; check them in the deployed site with
`curl -sI https://<vercel site>/ | grep -i cross-origin`.

## Checks once it is up

- `https://api.<domain>/api/health` answers from the engine; `https://api.<domain>/` is a 404.
- From a phone on mobile data (another network): open the app, make a wallet, and look for the hub
  in the wallet's peer list. A wrong WSS address gives no error, only no connection.
- `cd ops && node status.mjs` on the server: every node up, the AI's pay line ready.
- One Be the AI question end to end, and its receipt's "Check it yourself".

## The safety watcher on its own server

The PRD wants the watcher on a different machine from the one that pays, so one failure cannot take both.
Do this **before the first real person joins**: a watcher only guards what wallets have sent to it.

On the second, small server (the "guard"), with its own name `watch.<domain>`:

1. Copy the project to `/opt/blitz`, make the `blitz` user, `npm ci` in `ops/`.
2. `node setup-nodes.mjs watch`, then put its `FIBER_SECRET_KEY_PASSWORD=...` line from `ops/.env` in
   `/etc/blitz/fnn.env` (mode 600).
3. Copy `ops/deploy/systemd/*` to `/etc/systemd/system/`, `systemctl daemon-reload`, then
   `systemctl enable --now blitz-guard.target`.
4. `node guard-address.mjs` prints the watcher's wallet address. Send it a few hundred practice CKB
   from the faucet (it pays a fee only when it has to step in).
5. Nginx with `ops/nginx/guard.conf`.
6. Make a user `tunnel` that may only forward to port 8437
   (`authorized_keys`: `restrict,port-forwarding,permitopen="127.0.0.1:8437" ssh-ed25519 ...`).

On the main server:

- `node setup-nodes.mjs hub ai demo`, and add `WATCH_DOOR_PUBLIC_URL=wss://watch.<domain>/watch` to `ops/.env`
  before `node write-env.mjs`.
- Put the guard's name in `blitz-guard-tunnel.service`, and start `blitz-main.target` instead of `blitz.target`.
- Check: the Inside view shows the watcher as reachable and separate from the paying wallet.

## Still not covered

- A limit on how many calls one visitor can send through the door.
- Backups of `engine/data/blitz.sqlite` and of every node's `fiber/` and `ckb/` folders. Losing a
  node's store loses its pay lines; back them up while the node is stopped.
