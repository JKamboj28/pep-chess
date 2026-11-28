# Deploying PEP Chess

This guide takes PEP Chess from this repository to a public site with optional
PEP wagers, without touching the Telegram tipbot or its wallet.

Live staking stays **off** until every step in section 5 is done.

## 0. What runs where

| Process | Port | Purpose |
|---|---:|---|
| `pepchess-mp` (PM2) | 4000 (loopback) | Game server: serves the site, rooms, moves, clocks, results |
| `pepchess-api` (PM2) | 8001 (loopback) | Private escrow service; talks to the escrow node over RPC |
| `pepchess-pepecoind` (systemd) | RPC 44883 test / 33883 main | **Dedicated** Pepecoin Core node whose wallet holds only escrow |
| nginx | 80/443 | HTTPS in front of port 4000 (websockets included) |
| your tipbot + its pepecoind | unchanged | Not touched by any script here |

The old `pepchess-web` process (port 3000) is no longer needed: the game server
serves the built site itself.

Pepecoin's default ports are mainnet RPC 33873 / P2P 33874 and testnet RPC
44873 / P2P 44874. (22555, mentioned in old notes, is Dogecoin's.)

## 1. Inspect the server (read-only)

```bash
git clone https://github.com/JKamboj28/pep-chess.git /tmp/pepchess-inspect
bash /tmp/pepchess-inspect/deploy/inspect-server.sh > ~/pepchess-inspect.txt 2>&1
less ~/pepchess-inspect.txt
```

It prints which processes, ports, PM2 apps and checkouts exist, and the
Pepecoin node(s) status. It never prints RPC passwords, tokens, balances or
wallet files, and changes nothing.

Before replacing an older deployment, check that no **funded** game is in
progress on the old version: the old escrow backend kept matches in memory.

## 2. Secure the RPC credentials

The public `main` branch history contains default RPC username/password values
in `pep-chess-backend/rpc.py`. If your node ever used those values, change them
(or switch to the cookie file) and restart that node. Make sure no Pepecoin RPC
port is reachable from the internet:

```bash
ss -lntp | grep -E '3387|4487'      # should show 127.0.0.1 only
```

## 3. Install or update the site (free games work immediately)

As the user that runs PM2 (not root):

```bash
APP_DIR=/opt/pep-chess BRANCH=claude/lichess-grade-pond bash deploy/install.sh
```

Requirements: Node 22.13+, Python 3.10+, PM2. The script refuses to run over a
checkout with uncommitted changes, creates `/etc/pepchess/{mp,api}.env` once
(with a shared random service token) and only reloads `pepchess-mp` and
`pepchess-api`. Re-run it to update.

Then put nginx in front (`deploy/nginx-pepchess.conf`, replace the domain,
`certbot --nginx -d your.domain`) and open https://your.domain. Free online
rooms, bots and pass-and-play work now. The PEP wager card shows "OFFLINE".

## 4. Create the dedicated escrow node

PEP Chess must **not** use the tipbot's wallet. Pepecoin Core has one wallet
per node and picks coins from the whole wallet, so a shared wallet would let
either program spend the other's coins. The escrow service checks this and
refuses to stake if its wallet holds any coin that is not on a `pepchess:`
escrow address.

```bash
sudo bash deploy/escrow-node/setup.sh      # testnet by default
```

This starts a second `pepecoind` in `/var/lib/pepchess-node` with its own ports,
running as your user. It must download the chain once. On a 2 GB server two
nodes plus the apps are tight: watch `free -m`; 4 GB is more comfortable.

Back up `/var/lib/pepchess-node/testnet3/wallet.dat` (later the mainnet
`wallet.dat`) and `/var/lib/pepchess/escrow.sqlite3` together, off the server.
The signed-transaction journal in the database is part of payment recovery.

## 5. Turn on wagers — testnet first

Edit `/etc/pepchess/api.env`:

```
PEP_CHAIN=test
PEP_RPC_URL=http://127.0.0.1:44883
PEP_RPC_COOKIE=/var/lib/pepchess-node/testnet3/.cookie
PEP_CONFIRMATIONS=1
PEP_MIN_STAKE=1
PEP_MAX_STAKE=10000
```

`pm2 restart pepchess-api`, then check `curl -s 127.0.0.1:4000/health`
shows `"stakingAvailable":true,"chain":"test"`. Play a few testnet wagers in
two browsers: a win, a draw, a cancelled room, an overpayment and a partial
deposit.

**Mainnet** — only after the testnet games behave:

1. In `/var/lib/pepchess-node/pepecoin.conf` remove `testnet=1`, restart
   `pepchess-pepecoind` and let it sync.
2. In `api.env`: `PEP_CHAIN=main`, `PEP_ENABLE_MAINNET=yes`,
   `PEP_RPC_URL=http://127.0.0.1:33883`,
   `PEP_RPC_COOKIE=/var/lib/pepchess-node/.cookie`, `PEP_CONFIRMATIONS=3`
   and a modest `PEP_MAX_STAKE` at first.
3. `pm2 restart pepchess-api` and play one real 1 PEP game per outcome.

Optional platform fee: `PEP_PLATFORM_FEE_BPS=200` (2%) and
`PEP_PLATFORM_FEE_ADDRESS=<your external address>`. It is fixed for each match
when the match is created, taken only from decisive results (not draws or
refunds), and waived below 0.1 PEP. It is 0 by default.

## 6. What the escrow does (and does not) guarantee

- Custodial: the server's wallet holds both stakes until the game server
  reports the result. It is not a smart contract or multisig.
- The game server decides results from the moves it validated itself; clients
  cannot report a winner.
- Each payment is signed and stored before broadcast; retries resend the same
  transaction, so a payout cannot be sent twice.
- Overpayments of 0.1 PEP or more are returned once they confirm; smaller ones
  are settled with the final payout. Partial deposits show the outstanding
  amount. Late deposits to a closed room are refunded.
- There is no anti-cheating (engine detection) system yet. For real-money games
  this is a material risk; keep stakes modest.
- Check the wagering and cryptocurrency rules that apply to you and your
  players before opening real-money games to the public.
