"use strict";

const { createHash, createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const { Chess } = require("chess.js");

const seats = ["white", "black"];
const resultFor = seat => seat === "white" ? "1-0" : "0-1";
const other = seat => seat === "white" ? "black" : "white";
const keyFor = color => color === "w" ? "whiteMs" : "blackMs";
const hashToken = token => createHash("sha256").update(token).digest();

class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function admissionToken(game, seat, requestKey) {
  return createHmac("sha256", requestKey).update("pep-chess:seat:" + game.id + ":" + seat).digest("hex");
}

function issueToken(game, seat, requestKey) {
  const token = requestKey ? admissionToken(game, seat, requestKey) : randomBytes(32).toString("hex");
  game.tokens[seat] = hashToken(token).toString("hex");
  return token;
}

function seatFor(game, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  const digest = hashToken(token);
  return seats.find(seat => game.tokens[seat] && timingSafeEqual(Buffer.from(game.tokens[seat], "hex"), digest)) || null;
}

function stakeValue(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") throw new GameError(400, "Invalid PEP amount.");
  const text = String(value).trim();
  const match = /^(0|[1-9]\d{0,7})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new GameError(400, "Enter a PEP stake with at most two decimal places.");
  const fraction = (match[2] || "").replace(/0+$/, "");
  const whole = Number(match[1]);
  if (whole === 0 && !fraction) return null;
  if (whole < 1 || whole > 10000000 || (whole === 10000000 && fraction)) {
    throw new GameError(400, "The stake must be between 1 and 10,000,000 PEP.");
  }
  return match[1] + (fraction ? "." + fraction : "");
}

function payoutAddress(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{26,64}$/.test(value.trim())) {
    throw new GameError(400, "Enter a Pepecoin payout address for this network.");
  }
  return value.trim();
}

function durationValue(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new GameError(400, "Invalid time control.");
  return value;
}

function initializeChess(game) {
  const chess = new Chess();
  chess.setHeader("Event", "PEP Chess");
  chess.setHeader("Date", new Date(game.createdAt).toISOString().slice(0, 10).replaceAll("-", "."));
  chess.setHeader("White", "White");
  chess.setHeader("Black", "Black");
  chess.setHeader("TimeControl", String(game.clock.initialMs / 1000) + "+" + String(game.clock.incrementMs / 1000));
  for (const move of game.moves) chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  chess.setHeader("Result", game.result || "*");
  game.chess = chess;
  return game;
}

function createGame(id, body, now, defaultClock, requestKey) {
  const initialMs = durationValue(body.timeMs, defaultClock, 1000, 86400000);
  const incrementMs = durationValue(body.incrementMs, 0, 0, 300000);
  const colorPref = body.colorPref ?? "white";
  if (!["white", "black", "random"].includes(colorPref)) throw new GameError(400, "Select white, black or random.");
  const creator = colorPref === "random" ? seats[randomBytes(1)[0] % 2] : colorPref;
  const stake = stakeValue(body.stake);
  const game = {
    id, createdAt: now, updatedAt: now, revision: 0, creator, status: "waiting",
    tokens: { white: null, black: null }, moves: [], result: "", reason: "",
    drawOffer: null, drawOfferCount: { white: 0, black: 0 },
    clock: { whiteMs: initialMs, blackMs: initialMs, initialMs, incrementMs, running: false, active: "w", lastTs: null },
    pep: {
      stake, status: stake ? "awaiting_addresses" : null, error: null,
      whiteAddress: null, blackAddress: null, whiteEscrow: null, blackEscrow: null,
      matchId: null, createLocked: false, needsCorrection: false,
      whiteDeposit: 0, blackDeposit: 0, confirmedDeposits: 0, txIds: [],
      networkFee: 0, paymentMessage: "", chain: null
    }
  };
  if (stake && body.creatorAddress) game.pep[creator + "Address"] = payoutAddress(body.creatorAddress);
  const token = issueToken(game, creator, requestKey);
  return { game: initializeChess(game), token, creator };
}

function clockAt(game, now) {
  const clock = { ...game.clock };
  if (clock.running) {
    const key = keyFor(clock.active);
    clock[key] = Math.max(0, clock[key] - Math.max(0, now - clock.lastTs));
  }
  delete clock.lastTs;
  return clock;
}

function updateClock(game, now) {
  const display = clockAt(game, now);
  Object.assign(game.clock, display);
  game.clock.lastTs = game.clock.running ? Math.max(game.clock.lastTs, now) : null;
}

function startIfReady(game, whiteConnected, blackConnected, now) {
  if (game.status === "ended" || game.clock.running || !game.tokens.white || !game.tokens.black) return false;
  if (game.pep.stake && game.pep.status !== "ready_to_play") {
    game.status = "funding";
    return false;
  }
  if (!whiteConnected || !blackConnected) return false;
  game.status = "playing";
  game.clock.running = true;
  game.clock.active = game.chess.turn();
  game.clock.lastTs = now;
  return true;
}

function finish(game, result, reason, now) {
  updateClock(game, now);
  game.clock.running = false;
  game.clock.lastTs = null;
  game.result = result;
  game.reason = reason;
  game.status = "ended";
  game.drawOffer = null;
  game.chess.setHeader("Result", result || "*");
  if (game.pep.stake) {
    game.pep.status = reason === "aborted"
      ? (game.pep.matchId || game.pep.createLocked ? "refunding" : "aborted")
      : "settling";
    game.pep.error = null;
  }
}

// Mating possibility is about any legal continuation, not forced mate.
// A lone minor can sometimes mate when an opponent's piece blocks an escape.
function canMate(chess, color) {
  const pieces = chess.board().flat().filter(Boolean);
  const ours = pieces.filter(piece => piece.color === color && piece.type !== "k");
  if (!ours.length) return false;
  if (ours.some(piece => ["p", "r", "q"].includes(piece.type))) return true;
  if (ours.some(piece => piece.type === "n")) {
    return ours.length > 1 || pieces.some(piece => piece.color !== color && !["k", "q"].includes(piece.type));
  }
  const bishops = pieces.filter(piece => piece.type === "b");
  const squareColors = new Set(bishops.map(piece => chess.squareColor(piece.square)));
  return squareColors.size > 1 || pieces.some(piece => ["p", "n"].includes(piece.type));
}

function checkFlag(game, now) {
  if (!game.clock.running || game.status !== "playing") return false;
  if (clockAt(game, now)[keyFor(game.clock.active)] > 0) return false;
  const winner = game.clock.active === "w" ? "black" : "white";
  const enough = canMate(game.chess, winner[0]);
  finish(game, enough ? resultFor(winner) : "1/2-1/2", enough ? "timeout" : "timeout with insufficient material", now);
  return true;
}

function chessOutcome(game, now) {
  const chess = game.chess;
  if (chess.isCheckmate()) return finish(game, chess.turn() === "w" ? "0-1" : "1-0", "checkmate", now);
  if (chess.isStalemate()) return finish(game, "1/2-1/2", "stalemate", now);
  if (chess.isThreefoldRepetition()) return finish(game, "1/2-1/2", "threefold repetition", now);
  if (chess.isInsufficientMaterial()) return finish(game, "1/2-1/2", "insufficient material", now);
  if (chess.isDrawByFiftyMoves()) return finish(game, "1/2-1/2", "fifty-move rule", now);
}

function takeAction(game, seat, event, body, now) {
  if (!seat) throw new GameError(403, "Only a seated player can do that.");
  if (game.status === "ended") throw new GameError(409, "The game has ended.");
  if (event === "abort") {
    const freeEarly = !game.pep.stake && (game.moves.length === 0 || (seat === "black" && game.moves.length === 1));
    if (game.status === "playing" && !freeEarly) throw new GameError(409, "Play has started. Resign or offer a draw.");
    return finish(game, "", "aborted", now);
  }
  if (event === "set_pep_info") {
    if (!game.pep.stake) throw new GameError(409, "This is a free game.");
    if (game.pep.matchId || game.pep.createLocked || game.status === "playing") throw new GameError(409, "The escrow addresses are already locked.");
    if (body.stake != null && stakeValue(body.stake) !== game.pep.stake) throw new GameError(409, "The room's stake was fixed at creation.");
    const address = payoutAddress(body.address);
    if (address === game.pep[other(seat) + "Address"]) throw new GameError(400, "Each player must use a different payout address.");
    game.pep[seat + "Address"] = address;
    game.pep.needsCorrection = false;
    game.pep.error = null;
    return;
  }
  if (game.status !== "playing") throw new GameError(409, game.status === "funding" ? "Waiting for confirmed deposits and both players." : "Waiting for both players.");
  if (event === "move") {
    if (game.chess.turn() !== seat[0]) throw new GameError(409, "Wait for your turn.");
    if (!/^[a-h][1-8]$/.test(body.from) || !/^[a-h][1-8]$/.test(body.to) ||
        (body.promotion != null && !["q", "r", "b", "n"].includes(body.promotion))) throw new GameError(400, "Invalid move.");
    let move;
    try { move = game.chess.move({ from: body.from, to: body.to, promotion: body.promotion }); }
    catch { throw new GameError(400, "That move is illegal."); }
    updateClock(game, now);
    game.clock[keyFor(move.color)] += game.clock.incrementMs;
    game.clock.active = game.chess.turn();
    const { from, to, san, color, piece, promotion, captured } = move;
    game.moves.push({ from, to, san, color, piece, promotion, captured });
    if (game.drawOffer !== seat) game.drawOffer = null;
    chessOutcome(game, now);
    return;
  }
  if (event === "resign") return finish(game, resultFor(other(seat)), "resignation", now);
  if (event === "offer_draw") {
    if (game.drawOffer) throw new GameError(409, "A draw offer is already open.");
    if (game.drawOfferCount[seat] >= 3) throw new GameError(409, "You have used your three draw offers.");
    game.drawOfferCount[seat]++;
    game.drawOffer = seat;
    return;
  }
  if (event === "accept_draw" || event === "decline_draw") {
    if (game.drawOffer !== other(seat)) throw new GameError(409, "There is no opponent draw offer.");
    if (event === "accept_draw") finish(game, "1/2-1/2", "agreed draw", now);
    else game.drawOffer = null;
    return;
  }
  throw new GameError(400, "Unknown game action.");
}

module.exports = { seats, other, GameError, admissionToken, issueToken, seatFor, stakeValue, initializeChess, createGame, clockAt, updateClock, startIfReady, checkFlag, canMate, takeAction };
