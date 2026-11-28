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

Older deployments ran other PM2 apps on the same ports (for example
`pepchess-web` or `pepchess-frontend` on 3000, `mp-server` on 4000,
`pep-backend` on 8001). The two apps above replace them; section 3 says when to
stop them. The game server serves the built site itself, so nothing needs
port 3000 any more.

Pepecoin's default ports are mainnet RPC 33873 / P2P 33874 and testnet RPC
44873 / P2P 44874. 22555 is Dogecoin's default, but a node can still be
configured to use it (check `rpcport=` in its `pepecoin.conf`).

## 1. Inspect the server (read-only)

```bash
git clone --branch claude/lichess-grade-pond https://github.com/JKamboj28/pep-chess.git /tmp/pepchess-inspect
bash /tmp/pepchess-inspect/deploy/inspect-server.sh > ~/pepchess-inspect.txt 2>&1
less ~/pepchess-inspect.txt
```

(The `--branch` matters: `main` does not contain `deploy/`.)

It prints which processes, ports, PM2 apps and checkouts exist, and the
Pepecoin node(s) status. It never prints RPC passwords, tokens, balances or
wallet files, and changes nothing. Its "pepecoin node status" section makes
read-only RPC calls (`getwalletinfo`, `listunspent`, `listaccounts`; only
counts are printed) to every node it finds, **the tipbot's included**. If you
do not want the tipbot's node queried at all, skip that section:

```bash
sed '/^section "pepecoin node status/,/^fi$/d' /tmp/pepchess-inspect/deploy/inspect-server.sh | bash > ~/pepchess-inspect.txt 2>&1
```

Before replacing an older deployment, check that no **funded** game is in
progress on the old version: the old escrow backend kept matches in memory, so
**any** restart of it drops them, including a PM2 or Node upgrade.

## 2. Secure the RPC credentials

The public `main` branch history contains default RPC username/password values
in `pep-chess-backend/rpc.py`. If your node ever used those values, change them
(or switch to the cookie file) and restart that node. Make sure no Pepecoin RPC
port is reachable from the internet:

```bash
ss -lntp | grep pepecoind    # RPC ports (rpcport= in each pepecoin.conf) must be 127.0.0.1 only
```

The P2P port (33874 on mainnet) may listen publicly; that is normal.

## 3. Install or update the site (free games work immediately)

Requirements: Node 22.13+, Python 3.10+, PM2.

**Upgrading Node? Restart PM2 the right way.** PM2's daemon keeps running on
the old Node until it is restarted, and the new game server needs Node 22.
Check whether systemd starts PM2 at boot:

```bash
systemctl list-unit-files 'pm2*'
```

If that lists `pm2-<user>.service`, restart PM2 through systemd:

```bash
pm2 save && sudo systemctl restart pm2-$USER
```

Do **not** use `pm2 update` or `pm2 kill` on such a host: systemd sees its
daemon exit, runs the unit's stop command (`pm2 kill`) and every app stops.
Without that unit, `pm2 update` is fine.

**First install over an older deployment.** The old apps hold ports 4000 and
8001, so stop them first (the site is down from here until nginx serves the
new one). `install.sh` refuses to start while another process holds 4000 or
8001, before changing anything.

```bash
ss -Htn state established '( sport = :4000 or sport = :3000 )' | wc -l   # 0 = nobody connected
pm2 list                                           # note the old app names
pm2 stop pepchess-frontend mp-server pep-backend   # use the names you saw
ss -lntp | grep -E ':(3000|4000|8001)\b' || echo "ports free"
```

If an old backend process is still listed on 8001, stop it before continuing.

**Install or update**, as the user that runs PM2 (not root), from the section 1
clone:

```bash
cd /tmp/pepchess-inspect && git pull --ff-only
APP_DIR=/opt/pep-chess BRANCH=claude/lichess-grade-pond bash deploy/install.sh
```

The script refuses to run over a checkout with uncommitted changes, creates
`/etc/pepchess/{mp,api}.env` once (with a shared random service token) and
only reloads `pepchess-mp` and `pepchess-api`. Re-run it to update.

**nginx and HTTPS.** Get the certificate first: nginx refuses to load the
`listen 443 ssl` server until its certificate files exist.

1. Point your domain's DNS A record (and AAAA for IPv6) at the server, install
   nginx and certbot, and open the web ports:

   ```bash
   sudo apt-get install nginx certbot
   sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
   ```

2. Get the certificate while nginx's default site still serves `/var/www/html`
   on port 80:

   ```bash
   sudo certbot certonly --webroot -w /var/www/html -d your.domain --deploy-hook "systemctl reload nginx"
   ```

3. Install the site (renewals keep working through its port 80 block):

   ```bash
   sed 's/chess\.example\.com/your.domain/g' deploy/nginx-pepchess.conf | sudo tee /etc/nginx/sites-available/pepchess >/dev/null
   sudo ln -s /etc/nginx/sites-available/pepchess /etc/nginx/sites-enabled/pepchess
   sudo rm /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx
   ```

4. Open https://your.domain. Free online rooms, bots and pass-and-play work
   now. The PEP wager card shows "OFFLINE".

5. Remove the old apps and any firewall rules for their ports:

   ```bash
   pm2 delete pepchess-frontend mp-server pep-backend && pm2 save   # the names you stopped
   sudo ufw delete allow 3000/tcp; sudo ufw delete allow 4000/tcp
   ```

   Until they are deleted, PM2's saved list still holds them, and after a
   reboot an old app could take port 4000 again.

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
nodes plus the apps are tight: watch `free -m`; 4 GB is more comfortable, and
on 2 GB add swap first so a memory spike cannot get the tipbot's node killed.

- `setup.sh` keeps an existing `/var/lib/pepchess-node/pepecoin.conf`, so you
  can write your own first. Keep `rpcport=`/`port=` at the top level:
  Pepecoin Core 1.0.x ignores `[test]`/`[main]` sections.
- It runs whichever `pepecoind` is on `PATH`. On a shared host that is often
  the tipbot's binary: use it, but never replace or upgrade that file for
  PEP Chess, because the tipbot's node runs it too.
- Every `pepecoin-cli` command for this node needs
  `-datadir=/var/lib/pepchess-node`. Without it the command talks to the
  default node, which may be the tipbot's.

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

1. In `/var/lib/pepchess-node/pepecoin.conf` remove `testnet=1`, change
   `rpcport=44883` to `rpcport=33883` and `port=44884` to `port=33884`,
   restart `pepchess-pepecoind` and let it sync.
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
