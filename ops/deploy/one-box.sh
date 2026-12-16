#!/usr/bin/env bash
# Puts all of Blitz on ONE Linux server (Ubuntu 24.04, x86_64 or arm64), with free HTTPS and no domain to buy:
# the site at https://<ip-with-dashes>.sslip.io and the hub's browser address at hub.<that name>.
# Uses the state packed on the PC by pack-state.sh, so the nodes keep their keys, pay lines and history.
#
#   as root on the server:   bash one-box.sh <ip-with-dashes>.sslip.io [/root/blitz-state.tgz]
#
# Safe to run again. What it does:
#   packages (Nginx, certbot, Node 22) · user "blitz" · the code from GitHub in /opt/blitz · the packed state ·
#   settings for the public names · the Linux node program (fnn v0.10.1, SHA-256 checked) · the site build ·
#   certificates · Nginx · a firewall that lets in only SSH, 80 and 443 · cron that starts everything at boot
#   and every 2 minutes starts whatever stopped (run-all.mjs does nothing for a part that runs).
#
# Why not ops/deploy/systemd + Vercel (README.md there): that needs a domain and a second account, and is not
# tested. This runs the same scripts the PC runs every day (run-all.mjs, keep-nodes.mjs).
set -euo pipefail
HOST="${1:?usage: one-box.sh <name>.sslip.io [state.tgz]}"
STATE="${2:-/root/blitz-state.tgz}"
HUB="hub.$HOST"
REPO="https://github.com/Ritik200238/blitz.git"
DIR=/opt/blitz
[[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || { echo "bad name: $HOST" >&2; exit 1; }
as_blitz() { sudo -u blitz -H bash -lc "$*"; }

echo "== 1. Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q nginx certbot git curl ufw build-essential python3 ca-certificates
if ! command -v node >/dev/null || ! node -v | grep -Eq '^v(2[2-9]|[3-9][0-9])\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi
node -v

echo "== 2. Memory: add 4 GB swap if there is none (four Fiber nodes plus the site)"
if ! swapon --show | grep -q .; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 3. User and code"
id blitz >/dev/null 2>&1 || useradd -r -m -s /bin/bash blitz
# A second run pulls as blitz: the folder is theirs, and git refuses a folder owned by someone else.
if [ ! -d "$DIR/.git" ]; then git clone -q "$REPO" "$DIR"; else as_blitz "git -C $DIR pull -q --ff-only"; fi
if [ -f "$STATE" ] && [ ! -f "$DIR/ops/nodes/.state-unpacked" ]; then
  tar -xzf "$STATE" -C "$DIR"
  touch "$DIR/ops/nodes/.state-unpacked"
  echo "  unpacked $STATE"
fi
[ -f "$DIR/ops/.env" ] || { echo "No ops/.env: copy the packed state first (pack-state.sh on the PC)." >&2; exit 1; }
chown -R blitz:blitz "$DIR"
# Node keys, the database and the settings are for the blitz user only (Nginx's user reads nothing here).
chmod 750 "$DIR"
chmod -R go-rwx "$DIR/ops/nodes" "$DIR/engine/data" 2>/dev/null || true
chmod 600 "$DIR/ops/.env" "$DIR/engine/.env" "$DIR/ai/.env" "$DIR/app/.env.local" 2>/dev/null || true

echo "== 4. Dependencies"
for d in ops engine ai app; do as_blitz "cd $DIR/$d && npm ci --no-audit --no-fund --loglevel=error"; done

echo "== 5. Settings for the public names"
as_blitz "cd $DIR/ops && node -e \"
import('./lib/env.mjs').then(({ upsertEnv }) => upsertEnv('.env', { HUB_DOMAIN: '$HUB', WATCH_DOOR_PUBLIC_URL: 'wss://$HUB/watch' }))\""
# The hub tells the Fiber network its public address too (fiber-node-wss.md). Added once.
if ! grep -q "/dns4/$HUB/tcp/443/wss" "$DIR/ops/nodes/hub/config.yml"; then
  sed -i "s|^    # - \"/ip4/YOUR-FIBER-NODE-PUBLIC-IP/tcp/8228\"|&\n    - \"/dns4/$HUB/tcp/443/wss\"|" "$DIR/ops/nodes/hub/config.yml"
fi
grep -q "/dns4/$HUB/tcp/443/wss" "$DIR/ops/nodes/hub/config.yml" || { echo "could not add the hub's public address to config.yml" >&2; exit 1; }

echo "== 6. The Linux node program (keeps every key, config and password)"
as_blitz "cd $DIR/ops && node setup-nodes.mjs"

echo "== 7. Build the site"
as_blitz "cd $DIR/app && npm run build"

echo "== 8. Certificates (Let's Encrypt, no email kept)"
if [ ! -f "/etc/letsencrypt/live/$HOST/fullchain.pem" ]; then
  systemctl stop nginx || true
  certbot certonly --standalone -n --agree-tos --register-unsafely-without-email \
    --cert-name "$HOST" -d "$HOST" -d "$HUB" \
    --pre-hook 'systemctl stop nginx' --post-hook 'systemctl start nginx'
fi

echo "== 9. Nginx"
sed -e "s/__HOST__/$HOST/g" -e "s/__HUB__/$HUB/g" "$DIR/ops/deploy/one-box-nginx.conf" > /etc/nginx/sites-available/blitz
ln -sf /etc/nginx/sites-available/blitz /etc/nginx/sites-enabled/blitz
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable nginx >/dev/null
systemctl restart nginx

echo "== 10. Firewall: only SSH, 80 and 443 (the site's port 3000 is reachable only through Nginx)"
# The port SSH really listens on, so turning the firewall on never locks us out.
for p in $(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }') 22; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | head -8

echo "== 11. Start at boot, and start whatever stopped every 2 minutes"
# flock -o: the lock is not passed on to what run-all starts (engine, site, nodes keep running), so the next
# run is blocked only while a run is in progress, not for as long as those parts live.
RUN="cd $DIR/ops && flock -n -o /run/lock/blitz-run-all.lock env BLITZ_TRUST_REAL_IP=1 BLITZ_APP_URL=https://$HOST /usr/bin/node run-all.mjs >> $DIR/ops/nodes/cron-run-all.log 2>&1"
printf '@reboot %s\n*/2 * * * * %s\n' "$RUN" "$RUN" | crontab -u blitz -
as_blitz "cd $DIR/ops && BLITZ_TRUST_REAL_IP=1 BLITZ_APP_URL=https://$HOST node run-all.mjs"

echo "== 12. Checks"
curl -fsS "https://$HOST/api/health" && echo
as_blitz "cd $DIR/ops && node status.mjs" || true
echo
echo "Site: https://$HOST     Hub for browsers: wss://$HUB"
echo "Now delete $STATE (it holds secrets) once everything works."
