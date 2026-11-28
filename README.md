# PEP Chess — The Pond

A Pepecoin-themed chess arena. Play the Pond Bot at three strengths, share a board on one device, or create an online room and invite a friend. The board supports dragging, tapping, keyboard moves, promotion choices, legal move markers, color palettes, clocks, move review and PGN export. Completed games and ongoing solo games are saved in the browser.

## Board controls

Use the colour swatch beside **Board settings** to switch among nine palettes. The settings also control board size, piece animation, legal move markers and premoves. **Focus** fits the board to the screen and hides the other panels. Press Escape to leave focus mode.

Right-click a square for a circle and right-drag between two squares for an arrow. Repeat to remove an individual mark. Use **Draw** on touchscreens, select an ink colour, and tap or drag. During a solo or online opponent’s turn, queue one move by tapping or dragging as usual. The game checks it after the reply and discards it if the move is illegal. **Cancel** or Escape clears the premove. Pass-and-play has no premoves.

The three Pond bots are unrated. Their search settings and styles differ, but they have no calibrated human Elo.

## Play and run

Open **PEP-Chess.html** in a modern browser for the portable edition. The art, fonts, bot and rules are included. It supports solo and pass-and-play. The Node edition adds friend rooms and optional Pepecoin escrow. The hosted Worker edition has persistent free rooms. On a private hosted Site, room invitations only work for people with access to that Site.

Use Node 22.13 or newer, preferably Node 24. From the source directory:

```sh
npm ci
npm --prefix mp-server ci
npm run build
npm --prefix mp-server start
```

Open **http://localhost:4000**. Two people use separate browser profiles or devices to take the two seats. The invite carries only the room ID. A seat credential is stored in the browser that claimed it. Keep that browser's site data until the game and any payments finish. For internet play, serve this single origin over HTTPS through a reverse proxy with WebSocket support. Keep the room database on durable storage. The default is `mp-server/data/rooms.sqlite`; override with `PEP_ROOMS_DB`. Timed online games keep running during disconnects.

For frontend development, run the same multiplayer service, then run `npm run dev` from the root. Vite proxies the API and socket to port 4000. For a separately hosted frontend, configure `VITE_MP_SERVER_URL` at build time and allow its exact origin in the game server's `PUBLIC_ORIGINS`.

## Optional PEP matches

The public game server owns moves, clocks and game results. It calls the private FastAPI wallet service with a service token. Each player supplies their own payout address and gets their own escrow deposit address. Both players must fund their side on the configured chain. Payouts and refunds deduct transaction fees. A draw splits the eligible pot. Paid matches can be cancelled during setup and funding. After play starts, use resign or offer a draw.

1. Use a dedicated Pepecoin Core wallet on the same network as both players. Start with regtest. Keep the Core RPC and FastAPI listeners private. The old source included hard-coded RPC credentials. **Rotate those credentials on the original host before enabling live staking.**
2. Install Python 3.10+ and create a fresh virtual environment. Run `python -m pip install -r requirements.txt` in `pep-chess-backend`. Configure the values in `service.env.example` in the process environment. Use an independently generated secret of at least 32 characters for `PEP_SERVICE_TOKEN`. The wallet RPC accepts a cookie file or private credentials. Check the network and actual RPC port configured on your node.
3. In the backend directory run `python -m uvicorn main:app --host 127.0.0.1 --port 8001`. Use durable storage for `PEP_DB_PATH`.
4. On the Node game server set the same `PEP_SERVICE_TOKEN` and `PEPCHESS_API_URL=http://127.0.0.1:8001`. Start the game server. Its `/health` reports wallet availability and chain. When the wallet is ready the online setup displays the optional stake. An unavailable wallet leaves free games available.
5. Back up both SQLite databases and the Core wallet together. Original in-memory rooms aren't reconstructed by this release. Resolve any old funded room against the original wallet and records before replacing a running service. No production wallet, VM, or existing balances are included in this package.

After exporting the HTML, run `node tests/board-ui/interactions.mjs /path/to/PEP-Chess.html` to check drawings, valid and invalid premoves, reduced motion and the deposit selector in the actual bundle.

## Verification

```sh
node --test tests/local.test.mjs hosting/rooms.test.mjs
npm --prefix mp-server test
```

In `pep-chess-backend`, install `httpx` into the test environment and run `python -m unittest discover -s tests -v`. Set `PEPECOIND` to the absolute path to a Pepecoin Core executable to include two-node regtest checks. `npm --prefix mp-server run test:regtest` exercises the complete multiplayer-to-wallet path. See the test source for interpreter and binary path overrides. All transaction tests use temporary wallets and isolated test chains.

The single-file edition can be regenerated with `npm run build` followed by `node scripts/offline.mjs /path/to/PEP-Chess.html`. The hosted edition uses `hosting/build.mjs` after the Vite build and a Site manifest with D1 binding `DB`. Art and font credits are in `public/pond/`.


## Connect a hosted arena to the PEP deposit edition

Once the Node game server is available at your own public HTTPS origin, set **`PEP_DEPOSIT_GAME_URL`** in the hosted Worker's runtime settings to that origin. Use the public chess frontend, with no path, query, fragment or credentials. Check that its `/health` reports `stakingAvailable: true`, the intended `chain`, stake limits and confirmations. The hosted arena then exposes that origin as `depositGameUrl` in its own `/health`. Leaving it unset keeps the hosted arena's free rooms available.

Players open the deposit edition to create or join a funded room. Their seat and receipts stay with that edition. Signing back into the room with the saved seat returns transaction IDs and fees in `pep.txIds` and `pep.networkFee`, including via authenticated `GET /api/games/:id/pep/status`. Keep the wallet RPC and FastAPI service on their private addresses.
