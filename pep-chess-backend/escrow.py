"""A durable room ledger. Commit each signed transaction before broadcasting it."""
import json
import os
import sqlite3
import time
import uuid
from collections import defaultdict
from contextlib import contextmanager
from pathlib import Path

import wallet
from rpc import WalletError


class MatchError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


SCHEMA = """
CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY, external_id TEXT UNIQUE, chain TEXT, stake INTEGER NOT NULL,
    seats TEXT NOT NULL, white_total INTEGER DEFAULT 0, black_total INTEGER DEFAULT 0,
    status TEXT NOT NULL, result TEXT, message TEXT DEFAULT '', checked REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments (
    txid TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
    kind TEXT NOT NULL, raw TEXT NOT NULL, fee INTEGER NOT NULL,
    outputs TEXT NOT NULL, white_extra INTEGER NOT NULL, black_extra INTEGER NOT NULL,
    sent INTEGER DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS one_prepared ON payments(match_id) WHERE sent=0;
CREATE INDEX IF NOT EXISTS payment_match ON payments(match_id);
CREATE INDEX IF NOT EXISTS next_check ON matches(checked);
CREATE TABLE IF NOT EXISTS spent (
    input_tx TEXT NOT NULL, vout INTEGER NOT NULL, payment TEXT NOT NULL REFERENCES payments(txid),
    PRIMARY KEY(input_tx, vout)
);
"""


def db_path():
    return Path(os.getenv("PEP_DB_PATH", Path(__file__).parent / "data" / "escrow.sqlite3"))


def initialize():
    path = db_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with sqlite3.connect(path, timeout=30) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
        columns = {r[1] for r in db.execute("PRAGMA table_info(matches)")}
        # Platform fee terms are frozen per match when it is created.
        if "fee_bps" not in columns:
            db.execute("ALTER TABLE matches ADD COLUMN fee_bps INTEGER NOT NULL DEFAULT 0")
        if "fee_address" not in columns:
            db.execute("ALTER TABLE matches ADD COLUMN fee_address TEXT NOT NULL DEFAULT ''")


@contextmanager
def database(write=False):
    db = sqlite3.connect(db_path(), timeout=30)
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA foreign_keys=ON")
        if write:
            db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    finally:
        db.close()


def match(db, match_id):
    row = db.execute("SELECT * FROM matches WHERE id=?", (match_id,)).fetchone()
    if row is None:
        raise MatchError(404, "Match not found.")
    return row


def require_wallet(row):
    if wallet.check_wallet() != row["chain"]:
        raise WalletError("Match and wallet belong to different networks.")


def create(external, stake, white, black):
    with database(True) as db:
        existing = db.execute("SELECT * FROM matches WHERE external_id=?", (external,)).fetchone()
        addresses = {"white": white, "black": black}
        if existing:
            seats = json.loads(existing["seats"])
            if stake != existing["stake"] or any(addresses[s] != seats[s]["payout"] for s in wallet.SIDES):
                raise MatchError(409, "The room already has different escrow terms.")
            return existing["id"]
        chain = wallet.check_wallet() if stake else None
        fee_bps, fee_address = wallet.platform_fee() if stake else (0, "")
        if fee_bps and not wallet.external_address(fee_address):
            raise WalletError("PEP_PLATFORM_FEE_ADDRESS is not an external address on this network.")
        seats = {}
        for side in wallet.SIDES:
            address = addresses[side]
            if stake and not wallet.external_address(address):
                raise MatchError(422, f"{side.title()}'s payout address is not a valid external {chain} address.")
            if stake and fee_address and address == fee_address:
                raise MatchError(422, f"{side.title()}'s payout address cannot be the platform fee address.")
            seats[side] = {"payout": address, "deposit": "", "reserve": ""}
        match_id = uuid.uuid4().hex
        if stake:
            for side in wallet.SIDES:
                for field in ("deposit", "reserve"):
                    seats[side][field] = wallet.pep_rpc("getnewaddress", [f"pepchess:{match_id}:{side}:{field}"])
        db.execute("""INSERT INTO matches(id,external_id,chain,stake,seats,status,fee_bps,fee_address)
                      VALUES (?,?,?,?,?,?,?,?)""", (match_id, external, chain, stake,
                   json.dumps(seats), "waiting_for_deposits" if stake else "ready_to_play", fee_bps, fee_address))
        return match_id


def deposit_totals(seats):
    return {s: wallet.deposit_total(seats[s]["deposit"]) for s in wallet.SIDES}


def request_result(match_id, requested):
    """The authenticated game server owns the result. Freeze it across retries."""
    with database(True) as db:
        row = match(db, match_id)
        if row["result"]:
            if row["result"] != requested:
                raise MatchError(409, "This match already has another result.")
            return
        if row["stake"] and requested != "aborted":
            require_wallet(row)
            totals = deposit_totals(json.loads(row["seats"]))
            if min(totals.values()) < row["stake"]:
                raise MatchError(409, "Both deposits must be confirmed before settlement.")
        status = "aborting" if requested == "aborted" else "settling"
        db.execute("UPDATE matches SET status=?,result=? WHERE id=?", (status, requested, match_id))


def platform_cut(row):
    """The frozen platform fee for a decisive result, in ribbits.

    It is waived when smaller than a separately payable output (0.1 PEP)."""
    cut = (2 * row["stake"] * (row["fee_bps"] or 0)) // 10000
    return cut if row["fee_address"] and cut >= wallet.MIN_REFUND else 0


def by_address(outputs):
    grouped = defaultdict(int)
    for address, value in outputs:
        grouped[address] += value
    return dict(grouped)


def too_small(exc):
    return exc.code in (-4, -8) and any(s in str(exc).lower() for s in ("too small", "dust", "too little"))


def add_payment(db, row, kind, utxos, prepared, extras=None):
    extras = extras or {}
    txid = prepared["txid"]
    db.execute("""INSERT INTO payments(txid,match_id,kind,raw,fee,outputs,white_extra,black_extra)
                  VALUES (?,?,?,?,?,?,?,?)""", (txid, row["id"], kind, prepared["raw"],
                prepared["fee"], json.dumps(prepared["outputs"]), extras.get("white",0), extras.get("black",0)))
    db.executemany("INSERT INTO spent(input_tx,vout,payment) VALUES (?,?,?)",
                   [(u["txid"], u["vout"], txid) for u in utxos])


def set_status(db, row, status, message=""):
    db.execute("UPDATE matches SET status=?,message=?,checked=? WHERE id=?",
               (status, message, time.time(), row["id"]))


def tx_step(match_id):
    """One state transition per commit; returns True if another step is available."""
    with database(True) as db:
        row = match(db, match_id)
        if not row["stake"]:
            status = ("aborted" if row["result"] == "aborted" else "settled") if row["result"] else "ready_to_play"
            set_status(db, row, status)
            return False
        require_wallet(row)
        pending = db.execute("SELECT * FROM payments WHERE match_id=? AND sent=0", (match_id,)).fetchone()
        if pending:
            wallet.broadcast(pending["raw"], pending["txid"])
            db.execute("UPDATE payments SET sent=1 WHERE txid=?", (pending["txid"],))
            if pending["kind"] == "result":
                set_status(db, row, "settled")
            return True

        seats = json.loads(row["seats"])
        totals = deposit_totals(seats)
        db.execute("UPDATE matches SET white_total=?,black_total=? WHERE id=?",
                   (totals["white"], totals["black"], match_id))
        coins = {s: wallet.spendable([seats[s]["deposit"], seats[s]["reserve"]]) for s in wallet.SIDES}
        prior = db.execute("""SELECT s.input_tx,s.vout,p.txid,p.raw FROM spent s JOIN payments p
                              ON p.txid=s.payment WHERE p.match_id=?""", (match_id,))
        recorded = {(r["input_tx"], r["vout"]): r for r in prior}
        for items in coins.values():
            for u in items:
                old = recorded.get((u["txid"], u["vout"]))
                if old:
                    # An eviction or reorg made an input reappear. Restore the
                    # journalled transfer. Never reuse its inputs for a second one.
                    wallet.broadcast(old["raw"], old["txid"])
                    return False
        held = {s: sum(wallet.units(u["amount"]) for u in coins[s]) for s in wallet.SIDES}
        if row["result"] == "aborted" or row["status"] == "settled":
            # Sweeping each seat separately also recovers deposits whose first
            # confirmation came after a cancellation or finished game.
            message = ""
            for side in wallet.SIDES:
                if not held[side]:
                    continue
                address = seats[side]["payout"]
                try:
                    prepared = wallet.prepare(coins[side], {address: held[side]}, {address})
                except WalletError as exc:
                    if not too_small(exc):
                        raise
                    message = "A small refund is below the wallet’s fee or minimum output. It remains in escrow and will be combined with later deposits."
                    continue
                add_payment(db, row, "refund_" + side, coins[side], prepared)
                return True
            set_status(db, row, "aborted" if row["result"] == "aborted" else "settled", message)
            return False

        refunded = db.execute("""SELECT COALESCE(sum(white_extra),0),COALESCE(sum(black_extra),0)
                                 FROM payments WHERE match_id=? AND sent=1""", (match_id,)).fetchone()
        expected = {s: totals[s]-refunded[i] for i,s in enumerate(wallet.SIDES)}
        stake = row["stake"]
        if any(expected[s] != held[s] for s in wallet.SIDES):
            # A previous surplus transaction may be accepted but its retained
            # stake output has not reached the confirmation policy yet.
            set_status(db, row, "settling" if row["result"] else "waiting_for_deposits",
                       "Waiting for the escrow balance to confirm.")
            return False
        if row["result"]:
            if min(held.values()) < stake:
                set_status(db, row, "settling", "Waiting for both deposits to reconfirm.")
                return False
            result = row["result"]
            extras = {s: held[s]-stake for s in wallet.SIDES}
            platform, fee_out = 0, {}
            if result == "draw":
                outputs = by_address((seats[s]["payout"], held[s]) for s in wallet.SIDES)
            else:
                loser = "black" if result == "white" else "white"
                platform = platform_cut(row)
                fee_out = {row["fee_address"]: platform} if platform else {}
                outputs = by_address([(seats[result]["payout"], 2*stake+extras[result]-platform),
                                      (seats[loser]["payout"], extras[loser]), *fee_out.items()])
            inputs = coins["white"] + coins["black"]
            # The network fee comes from the players' outputs, never the platform's.
            payers = set(outputs) - set(fee_out)
            try:
                prepared = wallet.prepare(inputs, outputs, payers)
            except WalletError as exc:
                # Some genuine surpluses cannot make a standard separate on-chain
                # output. Apply those ribbits to the fee without blocking the prize.
                if result == "draw" or not too_small(exc):
                    raise
                winner = seats[result]["payout"]
                try:
                    # First try to return the full surplus. A small valid output
                    # can fall below the relay minimum only when sharing the fee.
                    prepared = wallet.prepare(inputs, outputs, {winner})
                except WalletError as dust_error:
                    if not too_small(dust_error) or extras[loser] >= wallet.MIN_REFUND:
                        raise
                    prepared = wallet.prepare(
                        inputs, {winner: sum(held.values())-extras[loser]-platform, **fee_out},
                        {winner}, fee_contribution=extras[loser])
            add_payment(db, row, "result", inputs, prepared, extras)
            return True
        for side in wallet.SIDES:
            surplus = held[side] - stake
            if surplus < wallet.MIN_REFUND:
                continue
            address = seats[side]["payout"]
            try:
                prepared = wallet.prepare(coins[side], {seats[side]["reserve"]: stake, address: surplus}, {address})
            except WalletError as exc:
                if too_small(exc):
                    continue
                raise
            add_payment(db, row, "surplus_" + side, coins[side], prepared, {side: surplus})
            return True
        status = "ready_to_play" if min(held.values()) >= stake else "waiting_for_deposits"
        set_status(db, row, status)
        return False


def reconcile(match_id):
    # At most two excess/late refunds and a settlement are needed on one pass.
    for _ in range(10):
        if not tx_step(match_id):
            break


def view(match_id):
    with database() as db:
        row = match(db, match_id)
        seats = json.loads(row["seats"])
        payments = db.execute("SELECT * FROM payments WHERE match_id=? AND sent=1 ORDER BY rowid", (match_id,)).fetchall()
        result = {"matchId": row["id"], "stake": float(wallet.coins(row["stake"])), "chain": row["chain"],
                  "status": row["status"], "result": row["result"], "txIds": [p["txid"] for p in payments],
                  "paymentMessage": row["message"], "networkFee": wallet.coins(sum(p["fee"] for p in payments)),
                  "confirmations": wallet.confirmations(), "confirmedDeposits": 0, "exact": {}}
        under = []
        for side in wallet.SIDES:
            total = row[f"{side}_total"]
            extra = sum(p[f"{side}_extra"] for p in payments)
            actual_refund = any(
                p[f"{side}_extra"] and seats[side]["payout"] in json.loads(p["outputs"]) for p in payments
            )
            result.update({side+"Address": seats[side]["payout"], side+"Escrow": seats[side]["deposit"],
                           side+"Deposit": float(wallet.coins(total)), side+"ExtraAmount": float(wallet.coins(extra)),
                           side+"ExtraRefunded": actual_refund})
            result[side+"DepositExact"] = wallet.coins(total)
            result["exact"][side+"Deposit"] = wallet.coins(total)
            if total >= row["stake"]:
                result["confirmedDeposits"] += 1
            elif 0 < total and not row["result"]:
                under.append(f"{side.title()} needs {wallet.coins(row['stake']-total)} more PEP.")
        result["networkFeeExact"] = result["networkFee"]
        result["underDepositMessage"] = " ".join(under)
        result["platformFeeBps"] = row["fee_bps"] or 0
        result["platformFee"] = wallet.coins(sum(
            json.loads(p["outputs"]).get(row["fee_address"], 0) for p in payments
            if p["kind"] == "result" and row["fee_address"]))
        return result


def pending(match_id):
    """Unconfirmed amounts per seat, for display only (never used to pay)."""
    with database() as db:
        row = match(db, match_id)
    if not row["stake"] or row["result"]:
        return {}
    seats = json.loads(row["seats"])
    out = {}
    for side in wallet.SIDES:
        seen = wallet.seen_total(seats[side]["deposit"])
        out[side + "Pending"] = float(wallet.coins(max(0, seen - row[f"{side}_total"])))
    return out


def due_ids():
    with database() as db:
        return [r[0] for r in db.execute("""SELECT id FROM matches WHERE stake>0 AND checked<?
                              ORDER BY checked LIMIT 16""", (time.time()-20,))]


def background_tick():
    for match_id in due_ids():
        try:
            reconcile(match_id)
        except (WalletError, sqlite3.Error):
            # Rotate unavailable rows so one room cannot starve the rest.
            with database(True) as db:
                db.execute("UPDATE matches SET checked=? WHERE id=?", (time.time(),match_id))
