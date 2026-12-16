#!/usr/bin/env bash
# Moves Blitz off this PC: stops every part, turns off the start-at-login task, and packs what the server needs
# into one file (node keys and stores, the database, the .env files). Then copy it to the server and run
# one-box.sh there. Run from Git Bash on the PC, in the repo:   bash ops/deploy/pack-state.sh [out-file]
#
# AFTER THIS, NEVER START BLITZ ON THIS PC AGAIN while the server runs. Two copies of the same node key would
# both sign updates to the same pay lines; the other side may then publish an old state and the money can be lost.
#
# The file holds secrets (node password, funding key, admin password): it never goes into git, and is deleted
# from both machines once the server runs.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${1:-$HOME/blitz-state.tgz}"

echo "1. Stopping every part (engine, site, AI programs, keeper, nodes, door, cache)"
node ops/stop-all.mjs
echo "2. Turning off the start-at-login task, so this PC never starts a second copy"
node ops/install-autostart.mjs --remove || true

for port in 8427 8437 8447 8487 8497 8439 8409 8460 3000 8451 8450; do
  if (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null; then
    echo "Port $port still answers: something is still running. Stop it, then run this again." >&2
    exit 1
  fi
done

echo "3. Packing to $OUT"
# Logs and PID files are left out: PIDs mean nothing on another machine.
tar -czf "$OUT" \
  --exclude='*.log' --exclude='*.pid' --exclude='*.log.*' \
  ops/.env engine/.env ai/.env app/.env.local \
  ops/nodes/hub ops/nodes/watch ops/nodes/ai ops/nodes/demo ops/nodes/outside \
  ops/nodes/askworker ops/nodes/fakeworker ops/nodes/faucet ops/nodes/state.json \
  $(ls engine/data/blitz.sqlite engine/data/blitz.sqlite-wal engine/data/blitz.sqlite-shm 2>/dev/null)
ls -l "$OUT"
# So nothing on this PC can start these node keys again by mistake (run-all.mjs, the keeper, a test script):
# without ops/nodes they fail loudly instead of running a second copy. Logs stay in the renamed folder.
mv ops/nodes "ops/nodes.moved-to-server.$(date +%Y%m%d)"
echo "ops/nodes renamed: Blitz cannot start on this PC by mistake."
echo "Done. Next: scp -i ~/.ssh/blitz_deploy \"$OUT\" ops/deploy/one-box.sh root@<server>:/root/"
