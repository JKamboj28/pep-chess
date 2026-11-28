# PEP Chess — The Pond

Lichess-grade chess for the Pepecoin (PEP) community: play eight Stockfish
frogs, play a friend online for free, wager PEP against a friend, or pass and
play on one device.

## What's inside

- **The Lichess board.** [chessground](https://github.com/lichess-org/chessground),
  the board lichess.org uses: identical piece proportions, drag and
  click-to-move, premoves, right-click circles and arrows (Shift/Ctrl red, Alt
  blue, Shift+Alt yellow), legal-move dots, last-move and check highlights,
  king-onto-rook castling, the Lichess promotion picker and Lichess animation
  speeds (None, Fast 120 ms, **Normal 250 ms**, Slow 500 ms).
- **Bots.** Stockfish 19 (WASM, in a Web Worker) at the eight Lichess
  "play with the computer" settings (skill, depth and move time from Lichess's
  fishnet). Levels 1-3 reproduce Fairy-Stockfish's negative skill levels. They
  are not calibrated to Elo, so no ratings are shown; `scripts/bot-ladder.mjs`
  checks that each level beats the one below.
- **Sounds.** An original "Pond" wood set (move, capture, castle, promotion,
  check, checkmate, game start, win/loss/draw, low time) and the Lichess SFX set
  (AGPL). Played through Web Audio with Lichess's cue logic.
- **Game page.** Clocks with tenths under 10 s and Lichess's low-time warning,
  material difference, move list with keyboard navigation (← → ↑ ↓, f to
  flip), resizable board, takebacks and hints against the bot, archive and PGN.
- **Online.** Private rooms by invite link, server-authoritative moves, clocks
  and results, premoves, draw offers, resign/abort, reconnection.
- **PEP wagers.** Both players stake the same amount (2 decimals), each gets
  their own deposit address, the board unlocks when both deposits confirm, and
  the escrow service pays the winner (or refunds) automatically. See
  [DEPLOY.md](DEPLOY.md) for the custody model and safety checks.
- **Settings** (saved in the browser): 12 board colours, 10 piece sets,
  board size, animation, sound set and volume, legal moves, premoves,
  auto-queen, coordinates, confirmations.

## Run locally

Node 22.13+ and Python 3.10+.

```bash
npm ci
npm --prefix mp-server ci
npm run build
npm --prefix mp-server start          # http://localhost:4000
```

For frontend work run the game server, then `npm run dev` (Vite proxies the
API and socket to port 4000).

The escrow service (optional; without it the site offers free games only):

```bash
cd pep-chess-backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp service.env.example .env   # fill in, then:
.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8001 --env-file .env
```

## Tests

```bash
npm test                                   # rules, clocks, rooms
npm --prefix mp-server test                # game server
cd pep-chess-backend && python -m unittest discover -s tests
npm run build && node tests/e2e/run.mjs    # 14 browser tests (Playwright)
```

With Pepecoin Core binaries (`pepecoind`, `pepecoin-cli`) the wallet tests run
against two private regtest nodes:

```bash
PEPECOIND=/path/pepecoind python -m unittest discover -s pep-chess-backend/tests
PEPECOIN_BIN_DIR=/path/bin npm --prefix mp-server run test:regtest
PEPECOIN_BIN_DIR=/path/bin PYTHON=pep-chess-backend/.venv/bin/python node tests/e2e/pep-wager.mjs
```

The last one plays a complete wager in two browsers: invalid address,
partial and over-deposits, checkmate, payout and refund, checked on chain.

## Deploy

See [DEPLOY.md](DEPLOY.md): read-only server inspection, installer, PM2,
nginx, and a dedicated escrow node that keeps the tipbot's wallet separate.

## Legacy editions

`hosting/` (a ChatGPT-hosted Worker build) and `scripts/offline.mjs` (single
HTML file) come from the previous version and have not been updated for the
new engine and sound files.

## Licences

PEP Chess uses GPL software (chessground, Stockfish), so its source is public
here. Piece sets, sounds and artwork credits are in `public/piece/LICENSES.txt`,
`public/sound/*/README.txt` and `public/pond/ART-CREDITS.txt`, and in the
site's "Credits & licences" dialog.
