# PEP Chess wallet service

Use a dedicated Pepecoin Core wallet for this service. The multiplayer server records the players and the chess result. Only that server calls these endpoints, with the same random `PEP_SERVICE_TOKEN` (at least 32 characters) on both services. Browser clients connect to the multiplayer server. Payout addresses belong to the players’ own external wallets on the selected chain.

## Run

1. Run a synced Pepecoin Core node with its wallet loaded. Choose `regtest`, `test` or `main` explicitly. The service defaults to regtest and checks both the chain name and the Pepecoin genesis block. Use a wallet that can sign unattended. Keep the RPC interface private.
2. In a virtual environment, install `python -m pip install -r requirements.txt`. Copy `service.env.example` to a private environment file. Point `PEP_RPC_COOKIE` at the node’s cookie or set your RPC username and password. Set a persistent absolute `PEP_DB_PATH`, keep that directory private, and give its service account write access. Back up the wallet and a consistent SQLite backup. The signed transaction journal is part of payment recovery.
3. Export those variables in your service manager and start `python -m uvicorn main:app --host 127.0.0.1 --port 8001` from this directory. `GET /health` must report your intended chain. The multiplayer service needs the same bearer token and the private escrow URL. Select the number of block confirmations with `PEP_CONFIRMATIONS` (minimum and default 1).

The previous version embedded RPC credentials and kept matches only in memory. Rotate any matching credentials on your node. Finish or reconcile open legacy matches before stopping that process. Its balances cannot be reconstructed from an empty new database alone. Dedicated escrow outputs should only be spent by this service.

## Deposits and payouts

- Each seat has an external payout address and an individual deposit address. Enter 1 through 10,000,000 PEP per seat, to eight decimals. The room’s external ID freezes its terms and makes retries return the same deposit addresses.
- The service uses only confirmed spendable outputs assigned to the room. Overpayments of at least 0.1 PEP are returned automatically when their output is economically spendable. The retained stake must confirm again. Smaller surpluses are included in settlement. Both players must fully fund before play.
- Wins pay the winner both stakes. Draws and pregame cancellations refund the relevant contributors. The network fee comes from the outgoing transfer. A losing player’s surplus too small for its own standard output goes towards the network fee. For an isolated refund below relay or fee limits, the original UTXO stays in escrow until another payment to that address makes a refund possible. Avoid sending further deposits after a match closes.
- The database stores each signed transaction and its inputs before broadcast. A retry submits identical bytes and recovers an existing receipt when the payment is already mined. A settled receipt means the network node accepted the transaction. The chain independently confirms it. A periodic worker reconciles in-flight and closed rooms, including deposits that first confirm after cancellation.
- Use Core 1.1.0-compatible RPC methods, including `signrawtransaction`. An unavailable or locked wallet pauses payment. After reconnecting the same wallet and ledger, the service resumes from its recorded intent.

## Test

`python -m pip install -r requirements-test.txt`, then `python -m unittest discover -s tests -v`. Set `PEPECOIND=/absolute/path/to/pepecoind` to also run the two-node wallet tests. The fixture starts both as private regtest processes using fresh temporary wallets, mines its own blocks, and verifies confirmed balances, fee deductions, surplus and late refunds, and safe retries when a broadcast acknowledgement is lost. It never reads an existing wallet.
