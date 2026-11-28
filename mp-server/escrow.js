"use strict";

const { GameError } = require("./game");

const STATE_KEYS = ["whiteDeposit", "blackDeposit", "confirmedDeposits", "networkFee", "paymentMessage",
  "whiteExtraAmount", "blackExtraAmount", "whiteExtraRefunded", "blackExtraRefunded", "txIds",
  "whiteDepositExact", "blackDepositExact", "networkFeeExact", "whiteEscrow", "blackEscrow",
  "whitePending", "blackPending", "underDepositMessage", "confirmations", "platformFeeBps", "platformFee"];

function escrowService({ apiBase, token, fetchImpl = fetch, commit, tryStart, pollMs = 5000, now = Date.now }) {
  const jobs = new Map();
  const nextCheck = new Map();
  let healthCache = null;
  let healthPromise = null;
  let stopping = false;

  async function request(route, body) {
    if (!token) throw new GameError(503, "The PEP wallet service is not configured.");
    let response;
    try {
      response = await fetchImpl(apiBase.replace(/\/$/, "") + route, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(8000), redirect: "error"
      });
    } catch {
      throw new GameError(503, "The PEP wallet service is unreachable. Retrying automatically.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      // FastAPI's public validation and operational messages can be shown to
      // players. Never forward upstream bodies, headers, RPC URLs or tokens.
      const message = typeof data.detail === "string" ? data.detail.slice(0, 180) : "";
      if ([400, 422].includes(response.status)) throw new GameError(response.status, message || "The wallet could not validate these payout addresses.");
      if (response.status === 409) throw new GameError(409, message || "The wallet could not apply that operation.");
      throw new GameError(503, "The PEP wallet service is unavailable. Retrying automatically.");
    }
    return data;
  }

  async function health() {
    if (!token) return { stakingAvailable: false, chain: null };
    if (healthCache && healthCache.expires > now()) return healthCache.value;
    if (!healthPromise) healthPromise = request("/health").then(data => ({
      stakingAvailable: data.ok === true && ["regtest", "test", "main"].includes(data.chain),
      chain: data.chain || null, minStake: data.minStake || "1", maxStake: data.maxStake || "10000000",
      confirmations: data.confirmations || 1, platformFeeBps: data.platformFeeBps || 0
    })).catch(err => {
      if (err?.message) console.warn("PEP wallet unavailable:", err.message);
      return { stakingAvailable: false, chain: null };
    }).then(value => {
      healthCache = { value, expires: now() + 5000 };
      return value;
    }).finally(() => { healthPromise = null; });
    return healthPromise;
  }

  function applyData(game, data) {
    for (const key of STATE_KEYS) {
      if (Object.hasOwn(data, key)) game.pep[key] = data[key];
    }
    if (data.exact?.whiteDeposit != null) game.pep.whiteDepositExact = data.exact.whiteDeposit;
    if (data.exact?.blackDeposit != null) game.pep.blackDepositExact = data.exact.blackDeposit;
    if (data.networkFee != null) game.pep.networkFeeExact = String(data.networkFee);
    game.pep.error = null;
  }

  function wantsWork(game) {
    const pep = game.pep;
    if (!pep.stake) return false;
    if (game.status === "ended") return !["settled", "aborted"].includes(pep.status);
    if (game.status === "playing") return false;
    return Boolean(pep.matchId || (!pep.needsCorrection && pep.whiteAddress && pep.blackAddress));
  }

  async function advance(game) {
    const pep = game.pep;
    const wallet = await health();
    if (!wallet.stakingAvailable) throw new GameError(503, "The PEP wallet is unavailable. Retrying automatically.");
    if (wallet.chain !== pep.chain) throw new GameError(503, "The wallet network changed. Waiting for the original network.");
    if (!pep.matchId) {
      if (!pep.createLocked) {
        if (game.status === "ended" || !pep.whiteAddress || !pep.blackAddress) return;
        pep.createLocked = true;
        pep.status = "creating";
        commit(game);
      }
      // The stable ID and immutable addresses allow recovery if a created
      // match's HTTP response or the Node process was lost.
      let data;
      try {
        data = await request("/api/matches", {
          external_id: game.id, stake: pep.stake, white_address: pep.whiteAddress, black_address: pep.blackAddress
        });
      } catch (err) {
        if ([400, 422].includes(err.status)) {
          pep.createLocked = false;
          pep.needsCorrection = true;
          pep.status = game.status === "ended" ? "aborted" : "awaiting_addresses";
        }
        throw err;
      }
      if (typeof data.matchId !== "string" || !data.matchId) throw new GameError(503, "The wallet returned no match ID. Retrying automatically.");
      pep.matchId = data.matchId;
      applyData(game, data);
      pep.status = game.status === "ended" ? "refunding" : data.status;
      commit(game);
    }
    const base = "/api/matches/" + encodeURIComponent(pep.matchId);
    if (game.status === "ended") {
      const aborted = game.reason === "aborted";
      const result = { "1-0": "white", "0-1": "black", "1/2-1/2": "draw" }[game.result];
      if (!aborted && !result) throw new GameError(409, "Waiting for the server's final result.");
      const data = await request(base + (aborted ? "/abort" : "/result"), aborted ? {} : { result });
      applyData(game, data);
      if (data.status !== (aborted ? "aborted" : "settled")) throw new GameError(503, "The wallet is still processing this match.");
      pep.status = data.status;
      commit(game);
      return;
    }
    const data = await request(base);
    if (game.status === "ended") return; // An abort during the poll is authoritative.
    if (!["waiting_for_deposits", "ready_to_play"].includes(data.status)) throw new GameError(409, "The escrow record needs review before play.");
    const before = JSON.stringify(pep);
    applyData(game, data);
    pep.status = data.status;
    const started = tryStart(game);
    if (started || JSON.stringify(pep) !== before) commit(game);
  }

  function schedule(game, immediate = false) {
    if (stopping || !wantsWork(game)) return Promise.resolve();
    if (jobs.has(game.id)) return jobs.get(game.id);
    if (!immediate && (nextCheck.get(game.id) || 0) > now()) return Promise.resolve();
    nextCheck.set(game.id, now() + pollMs);
    const promise = advance(game).catch(err => {
      const error = err instanceof GameError ? err.message : "Unable to confirm escrow. Retrying automatically.";
      if (game.pep.error !== error) {
        game.pep.error = error;
        commit(game);
      }
    }).finally(() => {
      jobs.delete(game.id);
      if (!wantsWork(game)) nextCheck.delete(game.id);
    });
    jobs.set(game.id, promise);
    return promise;
  }
  // Ask the wallet whether a payout address is a valid external address on
  // its network, so a typo is reported to the player who entered it at once.
  async function validateAddress(address) {
    const wallet = await health();
    if (!wallet.stakingAvailable) throw new GameError(503, "The PEP wallet is offline. Try again shortly.");
    const data = await request("/api/validate-address", { address });
    if (data.valid !== true) {
      throw new GameError(400, "That is not a valid Pepecoin " + (wallet.chain === "main" ? "" : wallet.chain + " ") +
        "address you own (it must start with " + (wallet.chain === "main" ? "P" : "m or n") + " and must not be a PEP Chess deposit address).");
    }
    return true;
  }
  async function stop() { stopping = true; await Promise.allSettled(jobs.values()); }
  return { health, schedule, stop, validateAddress };
}

module.exports = { escrowService };
