#!/usr/bin/env bash
# Read-only inspection of the PEP Chess / Pepecoin host. Changes nothing.
# It never prints RPC passwords, tokens, wallet balances or wallet files.
#
#   bash deploy/inspect-server.sh > pepchess-inspect.txt 2>&1
#
# Then share pepchess-inspect.txt. Look through it first; it is meant to be
# safe to share, but it is your server.
set -u
section() { printf '\n===== %s =====\n' "$1"; }
redact() { sed -E 's/((rpc)?(user|password|pass|token|secret|auth|key)[A-Za-z_]*[=: ]+)[^ ,"]+/\1<redacted>/Ig'; }
have() { command -v "$1" >/dev/null 2>&1; }

section "host"
date; uname -a; uptime
(lsb_release -ds 2>/dev/null || cat /etc/os-release 2>/dev/null | head -3)
free -m; df -h / /home /opt 2>/dev/null | sort -u
nproc

section "runtimes"
for b in node npm pm2 python3 nginx certbot pepecoind pepecoin-cli; do
  printf '%-14s ' "$b"; if have "$b"; then command -v "$b"; else echo "not found"; fi
done
node -v 2>/dev/null; python3 --version 2>/dev/null; pm2 -v 2>/dev/null | tail -1

section "listening ports (who owns what)"
(ss -lntp 2>/dev/null || netstat -lntp 2>/dev/null) | redact

section "firewall"
(sudo -n ufw status verbose 2>/dev/null || ufw status 2>/dev/null || echo "ufw not readable without sudo")

section "pm2 processes"
if have pm2; then
  pm2 jlist 2>/dev/null | python3 -c '
import json,sys
try: apps=json.load(sys.stdin)
except Exception: apps=[]
for a in apps:
    e=a.get("pm2_env",{})
    print("%-24s status=%s cwd=%s script=%s restarts=%s" % (a.get("name"), e.get("status"), e.get("pm_cwd"), e.get("pm_exec_path"), e.get("restart_time")))
' 2>/dev/null || pm2 list
fi

section "systemd services of interest"
systemctl list-units --type=service --all --no-pager 2>/dev/null | grep -i -E 'pep|tip|bot|chess|nginx|caddy|uvicorn|node' || true

section "processes of interest (arguments redacted)"
ps -eo pid,user,etime,rss,args 2>/dev/null | grep -i -E 'pepecoind|uvicorn|tipbot|pep_tip|telegram|node |python' | grep -v grep | redact | cut -c1-220

section "pep-chess checkouts"
for d in /opt/pep-chess /home/*/pep-chess /root/pep-chess; do
  [ -d "$d" ] || continue
  echo "--- $d"
  ls -la "$d" | head -30
  if [ -d "$d/.git" ]; then
    git -C "$d" remote -v 2>/dev/null | head -2
    git -C "$d" branch --show-current 2>/dev/null
    git -C "$d" log --oneline -3 2>/dev/null
    echo "uncommitted changes:"; git -C "$d" status --short 2>/dev/null | head -20
  fi
  for f in mp-server/package.json pep-chess-backend/main.py mp-server/index.js; do
    [ -f "$d/$f" ] && echo "$f: $(wc -l < "$d/$f") lines, modified $(date -r "$d/$f" '+%F %T')"
  done
  ls -la "$d/mp-server/data" "$d/pep-chess-backend/data" 2>/dev/null
done

section "pepecoin data directories (config keys only, no values for secrets)"
for d in /home/*/.pepecoin /root/.pepecoin /var/lib/pepecoin* /var/lib/pepchess-node; do
  [ -d "$d" ] || continue
  echo "--- $d (owner $(stat -c %U "$d"))"
  ls -la "$d" 2>/dev/null | grep -v -E 'blk|rev' | head -20
  for conf in "$d"/*.conf; do
    [ -f "$conf" ] || continue
    echo "  $conf:"
    sed -E 's/^[[:space:]]*(rpcuser|rpcpassword|rpcauth)[[:space:]]*=.*/\1=<redacted>/' "$conf" | grep -v -E '^\s*(#|$)' | sed 's/^/    /'
  done
done

section "pepecoin node status (no balances)"
if have pepecoin-cli; then
  for d in /home/*/.pepecoin /root/.pepecoin /var/lib/pepchess-node; do
    [ -d "$d" ] || continue
    echo "--- datadir $d"
    pepecoin-cli -datadir="$d" getblockchaininfo 2>&1 | grep -E '"(chain|blocks|headers|initialblockdownload|verificationprogress|pruned)"'
    pepecoin-cli -datadir="$d" getwalletinfo 2>&1 | grep -E '"(walletversion|txcount|keypoolsize|unlocked_until)"' || true
    echo "unspent outputs: $(pepecoin-cli -datadir="$d" listunspent 0 2>/dev/null | grep -c '"txid"')"
    echo "labelled accounts: $(pepecoin-cli -datadir="$d" listaccounts 0 2>/dev/null | grep -c ':')"
    echo "pepchess escrow labels: $(pepecoin-cli -datadir="$d" listaccounts 0 2>/dev/null | grep -c 'pepchess')"
  done
else
  echo "pepecoin-cli not on PATH"
fi

section "local health endpoints"
for u in http://127.0.0.1:4000/health http://127.0.0.1:8001/health http://127.0.0.1:3000/; do
  printf '%s -> ' "$u"; curl -s -m 4 -o /tmp/.pepchess-h -w '%{http_code}' "$u" 2>/dev/null; echo " $(head -c 300 /tmp/.pepchess-h 2>/dev/null)"
done
rm -f /tmp/.pepchess-h

section "web server sites"
ls -la /etc/nginx/sites-enabled 2>/dev/null
grep -h -E 'server_name|proxy_pass|listen' /etc/nginx/sites-enabled/* 2>/dev/null | sed 's/^/  /'
ls /etc/letsencrypt/live 2>/dev/null

section "done"
echo "Nothing was changed."
