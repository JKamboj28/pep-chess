#!/usr/bin/env bash
# Installs or updates PEP Chess on a Linux host with PM2. Run as the account
# that owns the PM2 processes (not root). It only touches:
#   - the checkout in $APP_DIR
#   - /etc/pepchess/{mp,api}.env (created once, never overwritten)
#   - /var/lib/pepchess (room and escrow databases)
#   - the PM2 processes pepchess-mp and pepchess-api
# It never touches pepecoind, any wallet, or the Telegram tipbot.
#
# From a checkout of the branch (e.g. the DEPLOY.md section 1 clone):
#   APP_DIR=/opt/pep-chess BRANCH=claude/lichess-grade-pond bash deploy/install.sh
set -euo pipefail
APP_DIR=${APP_DIR:-/opt/pep-chess}
BRANCH=${BRANCH:-claude/lichess-grade-pond}
REPO=${REPO:-https://github.com/JKamboj28/pep-chess.git}
CONF=${PEPCHESS_CONF_DIR:-/etc/pepchess}
DATA=/var/lib/pepchess
say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || die "Run this as the PM2 user, not root (it uses sudo where needed)."
command -v node >/dev/null || die "Node.js 22.13+ is required."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || die "Node $(node -v) is too old: install Node 22.13+ (e.g. from NodeSource) first."
command -v python3 >/dev/null || die "python3 is required."
python3 -c 'import sys; sys.exit(0 if sys.version_info>=(3,10) else 1)' || die "Python 3.10+ is required."
command -v pm2 >/dev/null || die "pm2 is required (npm i -g pm2)."

# Ports 4000 and 8001 must be free or already held by our own PM2 apps. Older
# deployments ran under other PM2 names (pepchess-web, pepchess-frontend,
# mp-server, pep-backend); a leftover on either port would make the new app
# crash-loop after the build. Checked before anything is changed.
port_free_or_ours() { # $1 port, $2 PM2 app allowed to hold it
  local pids ours
  [ -n "$(ss -Hlnt "sport = :$1" 2>/dev/null)" ] || return 0
  pids=$(ss -Hlntp "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)
  ours=$(pm2 pid "$2" 2>/dev/null | tr -d '[:space:]' || true)
  [ -n "$pids" ] && [ -n "$ours" ] && [ "$pids" = "$ours" ]
}
for pp in 4000:pepchess-mp 8001:pepchess-api; do
  port_free_or_ours "${pp%%:*}" "${pp#*:}" || {
    ss -Hlntp "sport = :${pp%%:*}" 2>/dev/null || true
    die "Port ${pp%%:*} is held by something other than ${pp#*:}. Stop the older PEP Chess processes first (DEPLOY.md section 3); nothing was changed."
  }
done

say "Checkout $BRANCH in $APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  if [ -n "$(git -C "$APP_DIR" status --porcelain --untracked-files=no)" ]; then
    git -C "$APP_DIR" status --short
    die "$APP_DIR has uncommitted changes. Commit or stash them first; nothing was changed."
  fi
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH" 2>/dev/null || git -C "$APP_DIR" checkout -b "$BRANCH" "origin/$BRANCH"
  git -C "$APP_DIR" merge --ff-only "origin/$BRANCH"
else
  sudo install -d -o "$(id -un)" -g "$(id -gn)" "$APP_DIR"
  git clone --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"

say "Build the site"
npm ci --no-audit --no-fund
npm run build
npm --prefix mp-server ci --omit=dev --no-audit --no-fund

say "Escrow service environment"
python3 -m venv pep-chess-backend/.venv
pep-chess-backend/.venv/bin/pip install -q --upgrade pip
pep-chess-backend/.venv/bin/pip install -q -r pep-chess-backend/requirements.txt

say "Configuration in $CONF"
sudo install -d -m 750 -o "$(id -un)" -g "$(id -gn)" "$CONF"
sudo install -d -m 700 -o "$(id -un)" -g "$(id -gn)" "$DATA"
if [ ! -f "$CONF/mp.env" ] || [ ! -f "$CONF/api.env" ]; then
  token="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
  [ -f "$CONF/mp.env" ] || sed "s/^PEP_SERVICE_TOKEN=.*/PEP_SERVICE_TOKEN=$token/" deploy/mp.env.example > "$CONF/mp.env"
  [ -f "$CONF/api.env" ] || sed "s/^PEP_SERVICE_TOKEN=.*/PEP_SERVICE_TOKEN=$token/" deploy/api.env.example > "$CONF/api.env"
  chmod 600 "$CONF/mp.env" "$CONF/api.env"
  echo "Created $CONF/mp.env and $CONF/api.env (shared service token generated)."
  echo "Staking stays OFF until api.env points at the dedicated escrow node."
else
  echo "Keeping existing $CONF/*.env"
fi

say "Start or reload pepchess-mp and pepchess-api"
pm2 startOrReload deploy/ecosystem.config.cjs
pm2 save

say "Health"
healthy=
for i in $(seq 1 20); do
  if out=$(curl -fs -m 3 http://127.0.0.1:4000/health); then echo "Game server: $out"; healthy=1; break; fi
  sleep 1
done
[ -n "$healthy" ] || echo "Game server did not answer on 127.0.0.1:4000 within 20 s: see 'pm2 logs pepchess-mp'."
echo "Escrow service: $(curl -s -m 3 http://127.0.0.1:8001/health || echo 'not answering')"
echo
echo "Next: put nginx in front of 127.0.0.1:4000 (DEPLOY.md section 3). Once the new"
echo "apps work, delete any older PEP Chess PM2 apps and save the list, e.g.:"
echo "  pm2 delete pepchess-web pepchess-frontend mp-server pep-backend; pm2 save"
