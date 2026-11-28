#!/usr/bin/env bash
# Creates the dedicated PEP Chess escrow node. Run with sudo from the account
# that runs PM2 (e.g. `sudo bash deploy/escrow-node/setup.sh`). It does not
# touch any existing pepecoind, its data directory, the tipbot or its wallet.
set -euo pipefail
NODE_DIR=${NODE_DIR:-/var/lib/pepchess-node}
RUN_AS=${RUN_AS:-${SUDO_USER:-$(id -un)}}
here="$(cd "$(dirname "$0")" && pwd)"
PEPECOIND="$(command -v pepecoind || true)"
[ -n "$PEPECOIND" ] || { echo "pepecoind not found on PATH. Install Pepecoin Core 1.1 first."; exit 1; }
CLI="$(dirname "$PEPECOIND")/pepecoin-cli"
[ "$RUN_AS" != root ] || { echo "Set RUN_AS to the (non-root) account that runs PM2."; exit 1; }
install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$NODE_DIR"
if [ ! -f "$NODE_DIR/pepecoin.conf" ]; then
  install -m 600 -o "$RUN_AS" -g "$RUN_AS" "$here/pepecoin.conf.example" "$NODE_DIR/pepecoin.conf"
fi
sed -e "s#^User=.*#User=$RUN_AS#" -e "s#^Group=.*#Group=$RUN_AS#" \
    -e "s#/usr/local/bin/pepecoind#$PEPECOIND#" -e "s#/usr/local/bin/pepecoin-cli#$CLI#" \
    -e "s#/var/lib/pepchess-node#$NODE_DIR#g" \
  "$here/pepchess-pepecoind.service" > /etc/systemd/system/pepchess-pepecoind.service
systemctl daemon-reload
systemctl enable --now pepchess-pepecoind
echo "Escrow node started as $RUN_AS in $NODE_DIR (testnet by default)."
echo "Watch it sync:  $CLI -datadir=$NODE_DIR getblockchaininfo"
echo "In /etc/pepchess/api.env use PEP_RPC_URL=http://127.0.0.1:44883 and"
echo "PEP_RPC_COOKIE=$NODE_DIR/testnet3/.cookie (mainnet: port 33883, $NODE_DIR/.cookie)."
