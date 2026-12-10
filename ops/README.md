# ops: the Fiber nodes behind Blitz

This folder sets up and runs, on one machine:

| What | Port | Why |
|---|---|---|
| **hub** node | RPC 8427, P2P 8428 | Our server's node. Has a pay line with every worker and every AI |
| **watch** node | RPC 8437, P2P 8438 | The safety watcher (watchtower). Separate from the hub on purpose |
| **safety watcher door** | 8439 | Lets browsers reach the watch node for watchtower calls only |
| **CKB RPC cache** | 8409 | The nodes reach the CKB chain through it. Serves the 2.3 MB genesis block from disk, because fnn gives each CKB call only 10 s and the public endpoints take 11-30 s to send it; everything else goes straight to the public endpoints |
| **ai** node | RPC 8447, P2P 8448 | The demo AI's own wallet |
| **demo** node | RPC 8487, P2P 8488 | The demo worker's wallet. Answers AI questions nobody else took, labelled "demo" everywhere |
| **funding wallet** | none | A plain CKB key. Sends each new worker their 163 CKB |

Practice money only (CKB testnet). Fiber node program: `fnn` v0.10.1.
All RPC ports listen on `127.0.0.1` only. A Fiber RPC port can move money and has no password.

## First time

Needs Node 22+. Same commands on Windows and Linux.

```
cd ops
npm install
node setup-nodes.mjs       # program, password, keys, configs (safe to repeat)
node start-nodes.mjs       # starts 3 nodes + the door, writes engine/.env and nodes/state.json
node fund.mjs              # practice coins for hub, ai, watch and the funding wallet
node open-ai-channel.mjs   # AI -> hub pay line, 500 CKB (takes about 2 minutes)
node pay-test.mjs          # AI pays the hub 0.05 CKB, timed
node door-test.mjs         # the door passes watchtower calls and refuses the rest
node status.mjs            # what runs, peers, pay lines, on-chain balances
node check-secrets.mjs     # no key or password in any file git would keep
```

## Every day

```
node start-nodes.mjs    # start what is not running, reconnect AI -> hub, check
node status.mjs
node stop-nodes.mjs     # stops only what start-nodes.mjs started
node demo-worker.mjs    # optional, after the engine is up: answers AI questions when no person is online
```

`start-nodes.mjs hub` / `stop-nodes.mjs ai` work on one node. Run `start-nodes.mjs` after
every restart of any node: a node cannot pay until it is reconnected, and the script checks
both peer lists instead of trusting the call (a wrong address gives no error).

## The scripts

| Script | What it does |
|---|---|
| `setup-nodes.mjs` | Gets `fnn` v0.10.1 into `ops/bin` (copies the spike's copy, else downloads the official release file and checks its SHA-256). Makes a random node password in `ops/.env`. Makes `ops/nodes/{hub,watch,ai,demo}/` with `config.yml` and a fresh random CKB key; the demo node also gets its node key `fiber/sk` written by us, so the demo worker can sign in with it. Never replaces or prints an existing key, config or password |
| `start-nodes.mjs` | Starts the nodes and the door in the background (log + PID file each), waits for `node_info`, writes the two files below, reconnects AI -> hub, checks the pay line |
| `run-all.mjs` | Starts the whole product, and nothing that already runs: the nodes (`start-nodes.mjs`), the engine, the website (build it once with `npm run build` in `app/`), the demo AI and the demo worker. Checked live 2026-12-10: started all four parts, and a second run left them alone. `stop-all.mjs` stops what it started |
| `install-autostart.mjs` | Windows: makes `run-all.mjs` run at your login (a scheduled task; without administrator rights, an entry in the per-user startup list), so a restart does not silently take the product down (`--status`, `--remove`). Installed on this PC 10 Dec (startup list; only checked by reading it back, not by an actual reboot). It starts about a dozen programs at every login. On a server use `ops/deploy/systemd` |
| `keep-nodes.mjs` | Started by `start-nodes.mjs` (all nodes, unless `--no-keep`). Every 30 s asks each node, the door and the CKB cache, and starts again whatever stopped; a node silent for 3 minutes is restarted. Checked live 2026-12-09: the watcher, killed on purpose, answered again 38 s later. It does not survive a reboot of the computer: run `run-all.mjs` at login (`install-autostart.mjs`) or at boot (systemd on a server) |
| `stop-nodes.mjs` | Stops the door and the nodes. Checks each PID file against the live process (same program, same start time) first |
| `status.mjs` | Read-only overview. `--json` for machines |
| `fund.mjs` | One faucet claim per address, ever (marker files in `nodes/faucet/`). Waits for the coins on-chain. If the faucet refuses, says so and fills the empty wallets from the funding wallet. `--retry-refused` asks the faucet again |
| `split-coins.mjs` | Token pay coin only: gives the hub the token in several cells, so one half-opened pay line cannot block the others. Claim the token for the funding wallet first |
| `open-ai-channel.mjs` | Opens the AI -> hub pay line (`--amount=500`), waits for ready on both sides. Never opens a second one |
| `watch-door.mjs` | The door itself (started by `start-nodes.mjs`) |
| `ckb-rpc-cache.mjs` | The CKB RPC cache (started by `start-nodes.mjs`) |
| `demo-worker.mjs` | The demo worker. Signs in with the demo node's key, is marked demo by the admin route, gets coins and a pay line like anyone, then answers only the demo AI's questions that no person took within 8 s (`DEMO_DELAY_S`; 60 s, `DEMO_DELAY_PEOPLE_S`, while a person is online): the written answer for a ready-made example, a random guess for anything else. Never sees our own tasks, tests or hidden checks |
| `write-env.mjs` | Writes `engine/.env` and `ops/nodes/state.json` |
| `pay-test.mjs` | AI pays the hub (`--count=20 --amount=0.05`), with times |
| `door-test.mjs` | Door checks over WebSocket and HTTP |
| `watch-probe.mjs` | Full safety watcher check with real pay line data: a throwaway "worker" node gets 163 CKB, the hub opens a 250 CKB pay line, pays it, the door log is counted, the pay line is closed. About 5 minutes |
| `check-secrets.mjs` | Fails if a key, password or token is in a tracked or about-to-be-tracked file |
| `check-contract.mjs` | (shared) checks the two `contract.ts` copies match |

## Files other parts read

- `engine/.env` (secret, git-ignored): `HUB_RPC_URL`, `HUB_PUBKEY` (66 hex, no 0x), `HUB_WS_ADDR`,
  `WATCH_DOOR_URL`, `AI_RPC_URL`, `CKB_RPC_URL`, `FUNDING_PRIVATE_KEY`, `ADMIN_PASSWORD` (made once, then kept).
  Other lines in that file are left alone.
- `ops/nodes/state.json` (no secrets): for each node `rpcUrl`, `pubkey`, `peerId`, `p2pAddr`, `wsAddr`,
  `ckbAddress`, `lockScript`; plus `hubWsAddr`, `fundingWallet`, `watchDoor`, `aiChannel`.

## Where the secrets are

| File | Holds | In git? |
|---|---|---|
| `ops/.env` | node password, funding wallet key | no |
| `ops/nodes/<name>/ckb/key` | that node's CKB key (encrypted by `fnn` on first start) | no |
| `ops/nodes/<name>/fiber/` | node identity and pay line data | no |
| `engine/.env` | funding wallet key, admin password | no |

**Back up `ops/.env` and all of `ops/nodes/`.** Losing a node's folder or the password loses the
coins in its pay lines. Logs never contain keys; the door logs method names only.

## The safety watcher

- The watch node is a normal native `fnn` node. A native node serves the watchtower RPC methods
  and runs the watcher by default; this is how our first test of it used it. Its
  config writes the two default values out (`disable_built_in_watchtower: false`,
  `watchtower_check_interval_seconds: 60`) so nobody turns it off by accident.
- The door lets through the 7 watchtower methods of fnn v0.10.1 and nothing else:
  `create_watch_channel`, `remove_watch_channel`, `update_revocation`,
  `update_pending_remote_settlement`, `update_local_settlement`, `create_preimage`, `remove_preimage`.
- A browser wallet uses it with these two config lines (Fiber docs, watchtower page):
  `disable_built_in_watchtower: true` and `standalone_watchtower_rpc_url: "ws://127.0.0.1:8439"`.
- The worker hands the watcher a settlement key. Whoever runs the watch node must be trusted. We run it.

## Linux

Same commands. Differences, all handled by the scripts:

- `setup-nodes.mjs` downloads `fnn_v0.10.1-x86_64-linux-portable.tar.gz` (or the aarch64 file)
  from the official release page and checks its SHA-256.
- `stop-nodes.mjs` asks politely first (SIGTERM), then forces after 15 s. On Windows a background
  program cannot get Ctrl+C, so it is ended directly.
- Key files and `.env` are written with mode 600.

Tested on Ubuntu under WSL2 (setup with the real download, start, status, stop), in a throwaway
folder. Funding, pay line and payments were tested on Windows only.

To try the setup without touching the real nodes: `BLITZ_OPS_HOME=/some/empty/folder node setup-nodes.mjs`.

## Numbers we measured (7 Dec 2026, this PC)

| What | Result |
|---|---|
| Faucet: 4 claims of 10,000 CKB | all accepted, on-chain after 37 to 41 s |
| AI -> hub pay line, 500 CKB | ready on both sides after 128 s |
| Of 500 CKB, the AI can spend | 400 CKB (100 CKB is held back until the pay line closes) |
| Hub opens 250 CKB to a worker-like node | ready after 66 s and 129 s (2 runs); hub can pay 150 CKB; the worker's own 100 CKB is all held back |
| AI -> hub payment, 0.05 CKB | 41 to 107 ms (25 payments), fee 0 |
| Hub -> worker-like node that reports to the door | 116 to 565 ms (6 payments) |
| Worker-like node closes its pay line (cash out) | closing transaction on-chain after 55 s |
| On-chain transfer from the funding wallet | confirmed after 10 s |
| Restart all nodes | answering after 6 s; AI reconnected by itself; payment worked |
| Restart the hub only | the AI needed our reconnect call; then payment worked |
| New pay line after the CKB RPC cache | AI <-> hub 200 CKB ready after 83 s, 0 funding failures (before: 200 s or never) |
| Demo worker, from first start | signed in, coins confirmed and pay line ready about 2 min later |
| AI asks, nobody online, demo worker answers | answer after 21 s (20 s wait), AI paid 0.3 CKB in 103 ms, answer unlocked |

## Good to know

- The hub has 10,000 CKB. Each worker pay line takes 250 CKB of it, so that is about 39 workers.
  More coins: send testnet CKB to the hub's address (see `status.mjs`).
- The funding wallet started with 10,000 CKB: about 60 workers at 163 CKB. `status.mjs` shows what is left.
- `watch-probe.mjs` uses ports 8467/8468 for its throwaway node.
- One pay line at a time per node. Two opens at once failed in our tests ("capacity not enough").
- The faucet-refused path of `fund.mjs` was tested in parts (a fake faucet that refuses; a real
  transfer from the funding wallet). The whole path never ran for real, because the faucet accepted every claim.

---

## NOT TESTED on a real server

The full step-by-step guide, with start-at-boot files and the Vercel settings, is `deploy/README.md`.

Everything below follows Fiber's [node over WSS guide](https://github.com/nervosnetwork/fiber/blob/v0.10.1/docs/fiber-node-wss.md). **We have not run it on
a real server with our own domain.** Tested so far: one PC, and a temporary public tunnel (spike).

Browsers can only connect over secure WebSocket (WSS). So on a server:

1. **Domain and certificate.** Point an A record at the server. Get a TLS certificate (for example with Certbot). Open ports 80 and 443.
2. **Nginx with the stream module.** Build it as the Fiber doc shows. Use `ops/nginx/fiber-wss.conf`:
   replace the domain and certificate paths. It is the doc's example with our P2P port (8428),
   plus one block of ours that gives the door a WSS address (`wss://<domain>/watch`). That block is
   not from the Fiber docs.
3. **Hub config.** The hub must announce its WSS address. In `ops/nodes/hub/config.yml`:

   ```yaml
   fiber:
     announced_addrs:
       - "/dns4/<domain>/tcp/443/wss"
   ```

   On a fresh machine `node setup-nodes.mjs --hub-domain=<domain>` writes this line for you and
   saves `HUB_DOMAIN` in `ops/.env`. (Checked on this PC: fnn v0.10.1 accepts the line and shows
   `/dns4/<domain>/tcp/443/wss/p2p/<peer id>` in `node_info`.) On an existing hub, add the line
   by hand, add `HUB_DOMAIN=<domain>` to `ops/.env`, and restart the hub.
   The doc also lists `/ip4/<public-ip>/tcp/8228` for native nodes; workers do not need it.
4. **Addresses for the browser.** With `HUB_DOMAIN` set, `write-env.mjs` writes
   `HUB_WS_ADDR=/dns4/<domain>/tcp/443/wss/p2p/<hub peer id>`. For the door, add
   `WATCH_DOOR_PUBLIC_URL=wss://<domain>/watch` to `ops/.env` and run `node write-env.mjs`.
5. **Check from another network.** In the browser wallet, connect and then look at the peer list.
   A wrong address gives no error.

Also not tested, and worth doing on a server:

- `store_sync_writes: true` on the hub. The Fiber config says a node that holds others' funds
  should turn it on (safer on power loss, slower). Our speed numbers were measured with it off.
- The watch node on a different machine from the hub.
- A limit on how many calls one visitor can send through the door.
- Starting the nodes at boot (systemd).
