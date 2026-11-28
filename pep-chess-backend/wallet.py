"""Spend only confirmed outputs assigned to this room. Values are integer ribbits."""
import os
from decimal import Decimal

from rpc import WalletError, pep_rpc

UNIT = 100_000_000
MIN_STAKE = UNIT
MAX_STAKE = 10_000_000 * UNIT
# Amounts smaller than this can be too small for a separate standard refund.
MIN_REFUND = UNIT // 10
GENESIS = {
    "main": "37981c0c48b8d48965376c8a42ece9a0838daadb93ff975cb091f57f8c2a5faa",
    "test": "f9f4ea4ae7f6ea4c55040ede2019ba0a53e262f46ec9bce3dcda2cb11f96fc52",
    "regtest": "770975b0f98319520694563de107ff94fd501c0d1c16f3a405868faf36b51c28",
}
SIDES = ("white", "black")


def units(value):
    value = Decimal(str(value))
    if not value.is_finite() or value < 0 or value > Decimal("90000000000"):
        raise ValueError("Invalid PEP amount.")
    if value != value.quantize(Decimal("0.00000001")):
        raise ValueError("PEP supports up to eight decimal places.")
    return int(value * UNIT)


def coins(value):
    return format(Decimal(value) / UNIT, "f")


def confirmations():
    return max(1, int(os.getenv("PEP_CONFIRMATIONS", "1")))


def check_wallet():
    chain = os.getenv("PEP_CHAIN", "regtest")
    info = pep_rpc("getblockchaininfo")
    if chain not in GENESIS or info.get("chain") != chain or pep_rpc("getblockhash", [0]) != GENESIS[chain]:
        raise WalletError("The wallet is on a different Pepecoin network.")
    if info.get("initialblockdownload") or info.get("headers", 0) - info.get("blocks", 0) > 2:
        raise WalletError("The wallet is still synchronising.")
    if not pep_rpc("getwalletinfo").get("unlocked_until", 1):
        raise WalletError("The escrow wallet is locked.")
    return chain


def deposit_total(address):
    return units(pep_rpc("getreceivedbyaddress", [address, confirmations()]))


def spendable(addresses):
    return [u for u in pep_rpc("listunspent", [confirmations(), 9999999, addresses, False])
            if u.get("spendable") and u["address"] in addresses]


def prepare(utxos, gross_outputs, fee_payers, fee_contribution=0):
    """Quote the wallet fee, then sign *only* the room inputs with known recipients.

    fee_contribution is sub-threshold excess from a losing player. It covers the
    quoted fee first. Only a residual smaller than a separately payable output
    may raise the fee, and all other outputs are checked before signing.
    """
    inputs = [{"txid": u["txid"], "vout": u["vout"]} for u in utxos]
    gross_outputs = {k: v for k, v in gross_outputs.items() if v > 0}
    input_total = sum(units(u["amount"]) for u in utxos)
    if not inputs or sum(gross_outputs.values()) + fee_contribution != input_total:
        raise WalletError("Escrow inputs do not match this payment.")
    first_payer = next(address for address in gross_outputs if address in fee_payers)
    quote_outputs = dict(gross_outputs)
    quote_outputs[first_payer] += fee_contribution
    def raw(outputs):
        return pep_rpc("createrawtransaction", [inputs, {k: coins(v) for k, v in outputs.items()}])
    unsigned = raw(quote_outputs)
    decoded = pep_rpc("decoderawtransaction", [unsigned])
    indices = [o["n"] for o in decoded["vout"] if o["scriptPubKey"]["addresses"][0] in fee_payers]
    quote = pep_rpc("fundrawtransaction", [unsigned, {"subtractFeeFromOutputs": indices}])
    fee = units(quote["fee"])
    if quote["changepos"] != -1:
        raise WalletError("The wallet tried to use unrelated funds.")
    funded = pep_rpc("decoderawtransaction", [quote["hex"]])
    expected = {(u["txid"], u["vout"]) for u in utxos}
    if {(i["txid"], i["vout"]) for i in funded["vin"]} != expected:
        raise WalletError("The wallet tried to use unrelated inputs.")
    outputs = {o["scriptPubKey"]["addresses"][0]: units(o["value"]) for o in funded["vout"]}
    if set(outputs) != set(gross_outputs) or sum(outputs.values()) + fee != input_total:
        raise WalletError("Unexpected wallet transaction outputs.")
    if any(v > quote_outputs[k] or (k not in fee_payers and v != quote_outputs[k])
           for k, v in outputs.items()):
        raise WalletError("Unexpected escrow output amounts.")
    if fee_contribution:
        # If what remains is large enough to be paid, the caller included it as
        # its own output. Here it was below the documented refund threshold.
        reduction = max(0, outputs[first_payer] - gross_outputs[first_payer])
        outputs[first_payer] -= reduction
        fee += reduction
    signed = pep_rpc("signrawtransaction", [raw(outputs)])
    if not signed["complete"]:
        raise WalletError("Wallet could not sign the escrow transaction.")
    txid = pep_rpc("decoderawtransaction", [signed["hex"]])["txid"]
    return {"txid": txid, "raw": signed["hex"], "fee": fee, "outputs": outputs}


def broadcast(raw, txid):
    try:
        returned = pep_rpc("sendrawtransaction", [raw])
        if returned != txid:
            raise WalletError("Unexpected broadcast transaction ID.")
    except WalletError as exc:
        # When an acknowledgement was lost, the same signed bytes may already
        # be in a block. Never build another transaction for this intent.
        if exc.code == -27:
            known = pep_rpc("gettransaction", [txid])
            if known.get("confirmations", 0) > 0:
                return
        raise
