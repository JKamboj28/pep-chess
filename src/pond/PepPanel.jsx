// The PEP wager panel: payout addresses, both deposit slots side by side,
// and settlement receipts. All amounts come from the server's escrow record.
import React, { useState } from "react";
import { fmtPep } from "./util.js";

const STEP_TEXT = {
  awaiting_addresses: "Both players enter a payout address.",
  creating: "Creating escrow deposit addresses…",
  waiting_for_deposits: "Send your stake to your deposit address.",
  ready_to_play: "Both stakes confirmed. The clock starts when both players are here.",
  settling: "Game over. Paying out…",
  refunding: "Room closed. Refunding deposits…",
  settled: "Paid out.",
  aborted: "Room closed. Deposits refunded.",
};


function Slot({ side, pep, mine, label }) {
  const deposit = Number(pep[side + "Deposit"] || 0);
  const pending = Number(pep[side + "Pending"] || 0);
  const stake = Number(pep.stake);
  const outstanding = Math.max(0, stake - deposit - pending);
  const funded = deposit >= stake;
  const extra = Number(pep[side + "ExtraAmount"] || 0);
  const addressSet = pep[side + "AddressSet"];
  return (
    <div className={"slot " + side + (funded ? " funded" : "") + (mine ? " mine" : "")}>
      <div className="slot-head">
        <span className={"slot-dot " + side} />
        <b>{side === "white" ? "White" : "Black"}</b>
        <small>{label}</small>
      </div>
      <div className="slot-row">
        <span>Payout address</span>
        <b className={addressSet ? "ok" : "wait"}>{addressSet ? "Set" : "Waiting"}</b>
      </div>
      <div className="slot-row">
        <span>Confirmed</span>
        <b className={funded ? "ok" : ""}>
          {fmtPep(deposit)} / {fmtPep(stake)}
        </b>
      </div>
      {pending > 0 && (
        <div className="slot-row">
          <span>Unconfirmed</span>
          <b className="wait">{fmtPep(pending)}</b>
        </div>
      )}
      {!funded && outstanding > 0 && pep.status === "waiting_for_deposits" && (
        <div className="slot-row">
          <span>Still needed</span>
          <b className="due">{fmtPep(outstanding)}</b>
        </div>
      )}
      {extra > 0 && (
        <div className="slot-row">
          <span>Overpaid</span>
          <b>{fmtPep(extra)} {pep[side + "ExtraRefunded"] ? "· returned" : "· returning"}</b>
        </div>
      )}
    </div>
  );
}

function stepText(pep, result) {
  if (pep.status === "settled" && result) {
    if (result === "1/2-1/2") return "Draw: both stakes were returned to their payout addresses.";
    return "Paid out: the pot went to " + (result === "1-0" ? "White" : "Black") + "’s payout address.";
  }
  return STEP_TEXT[pep.status] || pep.status?.replaceAll("_", " ");
}

export default function PepPanel({ pep, seat, gameStatus, result, onSetAddress, onCopy, busy }) {
  const [address, setAddress] = useState("");
  if (!pep?.stake) return null;
  const locked = Boolean(pep.matchId) || ["creating", "ready_to_play", "settling", "settled", "refunding", "aborted"].includes(pep.status) || gameStatus === "playing" || gameStatus === "ended";
  const mineSet = pep[seat + "AddressSet"];
  const other = seat === "white" ? "black" : "white";
  const stake = Number(pep.stake);
  const showDeposit = pep.escrowAddress && pep.status === "waiting_for_deposits";
  const fee = Number(pep.platformFeeBps || 0);
  const owed = Math.max(0, Math.round((stake - Number(pep[seat + "Deposit"] || 0) - Number(pep[seat + "Pending"] || 0)) * 1e8) / 1e8);
  return (
    <section className="pep-panel" aria-label="PEP wager">
      <header>
        <img src="/pond/pepecoin.png" alt="" />
        <div>
          <b>{fmtPep(stake)} PEP each</b>
          <small>
            Pot {fmtPep(stake * 2)} PEP · {pep.chain === "main" ? "Pepecoin mainnet" : pep.chain || "Pepecoin"}
            {fee ? " · " + fee / 100 + "% fee on wins" : ""}
          </small>
        </div>
      </header>
      <p className={"pep-step" + (pep.error ? " err" : "")} role="status">
        {pep.error || stepText(pep, result)}
      </p>

      <div className={"address-box" + (locked ? " locked" : "")}>
        <label htmlFor="payout">Your payout address (where winnings and refunds go)</label>
        {pep.myAddress && <code className="addr">{pep.myAddress}</code>}
        {!locked && (
          <form
            className="join"
            onSubmit={(e) => {
              e.preventDefault();
              onSetAddress(address.trim());
            }}
          >
            <input
              id="payout"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={pep.chain === "main" ? "P…" : "Pepecoin address"}
              autoComplete="off"
              spellCheck="false"
            />
            <button className="secondary" disabled={busy || !address.trim()}>
              {mineSet ? "Change" : "Save"}
            </button>
          </form>
        )}
        {locked && <small className="muted">Locked for this match.</small>}
        {!pep[other + "AddressSet"] && !locked && <small className="muted">Waiting for your opponent’s payout address.</small>}
      </div>

      <div className="slots">
        <Slot side="white" pep={pep} mine={seat === "white"} label={seat === "white" ? "You" : "Opponent"} />
        <Slot side="black" pep={pep} mine={seat === "black"} label={seat === "black" ? "You" : "Opponent"} />
      </div>

      {showDeposit && (
        <div className="deposit-box">
          {owed > 0 ? (
            <span>
              Send exactly <b>{fmtPep(owed)} PEP</b> to your deposit address
            </span>
          ) : (
            <span>
              Received. Waiting for {pep.confirmations || 1} confirmation{(pep.confirmations || 1) > 1 ? "s" : ""} (about a minute per block).
            </span>
          )}
          <code className="addr big">{pep.escrowAddress}</code>
          <button type="button" className="secondary" onClick={() => onCopy(pep.escrowAddress)}>
            Copy deposit address
          </button>
          <small className="muted">
            Needs {pep.confirmations || 1} confirmation{(pep.confirmations || 1) > 1 ? "s" : ""}. Overpayments are returned
            automatically. This is not your payout address.
          </small>
        </div>
      )}

      {pep.paymentMessage && <p className="muted">{pep.paymentMessage}</p>}
      {pep.txIds?.length > 0 && (
        <div className="receipts">
          <span>Transactions{pep.networkFee ? " · network fee " + fmtPep(pep.networkFee) + " PEP" : ""}</span>
          {pep.txIds.map((id) => (
            <code key={id} className="addr" onClick={() => onCopy(id)} title="Copy transaction ID">
              {id}
            </code>
          ))}
        </div>
      )}
      <p className="custody-note">
        Escrow is held by the PEP Chess server’s wallet until the result is final. It is custodial, not a smart contract.
      </p>
    </section>
  );
}
