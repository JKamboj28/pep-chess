"""Spend only confirmed outputs assigned to this room. Values are integer ribbits."""
import os
import time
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


STAKE_STEP = UNIT // 100  # stakes use at most two decimal places
LABEL_PREFIX = "pepchess:"


def stake_limits():
    """Operator-configurable stake range, inside the absolute bounds."""
    try:
        low = units(os.getenv("PEP_MIN_STAKE", "1"))
        high = units(os.getenv("PEP_MAX_STAKE", "10000000"))
    except ValueError as exc:
        raise WalletError("Invalid PEP_MIN_STAKE or PEP_MAX_STAKE.") from exc
    if not (STAKE_STEP <= low <= high <= MAX_STAKE) or low % STAKE_STEP or high % STAKE_STEP:
        raise WalletError("Invalid PEP_MIN_STAKE or PEP_MAX_STAKE.")
    return low, high


def platform_fee():
    """(basis points, address). Charged only on decisive results; 0 by default."""
    raw = os.getenv("PEP_PLATFORM_FEE_BPS", "0").strip() or "0"
    if not raw.isdigit() or int(raw) > 1000:
        raise WalletError("PEP_PLATFORM_FEE_BPS must be a whole number from 0 to 1000 (10%).")
    bps = int(raw)
    address = os.getenv("PEP_PLATFORM_FEE_ADDRESS", "").strip()
    if bps and not address:
        raise WalletError("Set PEP_PLATFORM_FEE_ADDRESS to collect a platform fee.")
    return bps, (address if bps else "")


_dedicated = {"checked": 0.0}


def dedicated_wallet():
    """Refuse to operate on a wallet that also holds non-escrow coins.

    Pepecoin Core (like Dogecoin 1.14) has a single wallet per node and its
    coin selection is wallet-wide. If a tipbot or a person also spends from
    this wallet, Core may spend players' deposits. Every coin the escrow
    creates or receives sits on a "pepchess:" labelled address, so anything
    else means the wallet is shared.
    """
    if os.getenv("PEP_ALLOW_SHARED_WALLET") == "i-understand-deposits-can-be-spent-by-other-software":
        return
    now = time.monotonic()
    if now - _dedicated["checked"] < 60:
        return
    foreign = [u for u in pep_rpc("listunspent", [0, 9999999])
               if not str(u.get("account", u.get("label", ""))).startswith(LABEL_PREFIX)]
    if foreign:
        _dedicated["checked"] = 0.0
        raise WalletError("The escrow wallet holds coins that are not PEP Chess escrow (for example tipbot "
                          "funds). Use a dedicated Pepecoin Core wallet for PEP Chess.")
    _dedicated["checked"] = now


def check_wallet():
    chain = os.getenv("PEP_CHAIN", "regtest")
    if chain == "main" and os.getenv("PEP_ENABLE_MAINNET") != "yes":
        raise WalletError("Mainnet staking is switched off. Set PEP_ENABLE_MAINNET=yes once it has been tested.")
    info = pep_rpc("getblockchaininfo")
    if chain not in GENESIS or info.get("chain") != chain or pep_rpc("getblockhash", [0]) != GENESIS[chain]:
        raise WalletError("The wallet is on a different Pepecoin network.")
    if info.get("initialblockdownload") or info.get("headers", 0) - info.get("blocks", 0) > 2:
        raise WalletError("The wallet is still synchronising.")
    if not pep_rpc("getwalletinfo").get("unlocked_until", 1):
        raise WalletError("The escrow wallet is locked.")
    dedicated_wallet()
    return chain


def deposit_total(address):
    return units(pep_rpc("getreceivedbyaddress", [address, confirmations()]))


def seen_total(address):
    """Everything sent to the address, including unconfirmed payments."""
    return units(pep_rpc("getreceivedbyaddress", [address, 0]))


def external_address(address):
    """True when the address is valid on this chain and not owned by this wallet."""
    info = pep_rpc("validateaddress", [address])
    return bool(info.get("isvalid")) and not info.get("ismine") and not info.get("iswatchonly")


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
