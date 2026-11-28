"use strict";

const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const { createHash, randomBytes } = require("node:crypto");
const express = require("express");
const cors = require("cors");
const { Server } = require("socket.io");
const depositGameOrigin = require("../hosting/deposit-origin.cjs");
const { RoomStore } = require("./room-store");
const { escrowService } = require("./escrow");
const { seats, other, GameError, admissionToken, issueToken, seatFor, stakeValue, initializeChess, createGame, clockAt, updateClock,
  startIfReady, checkFlag, takeAction } = require("./game");

function createServer(options = {}) {
  const now = options.now || Date.now;
  const dbPath = options.dbPath || process.env.PEP_ROOMS_DB || path.join(__dirname, "data", "rooms.sqlite");
  const clockMs = Number(options.clockMs || process.env.INITIAL_CLOCK_MS || 300000);
  const tickMs = Number(options.tickMs || process.env.CLOCK_TICK_MS || 1000);
  const pollMs = Number(options.pollMs || process.env.PEP_POLL_MS || 5000);
  const maxRooms = Number(options.maxRooms || process.env.PEP_MAX_ROOMS || 2000);
  if (![tickMs, pollMs, clockMs, maxRooms].every(n => Number.isSafeInteger(n) && n > 0) ||
      clockMs < 1000 || clockMs > 86400000) throw new Error("Invalid game server configuration.");

  const app = express();
  app.disable("x-powered-by");
  const server = http.createServer(app);
  const depositGameUrl = depositGameOrigin(options.depositGameUrl ?? process.env.PEP_DEPOSIT_GAME_URL);
  const origins = new Set(String(options.origins ?? process.env.PUBLIC_ORIGINS ?? "").split(",").map(x => x.trim()).filter(Boolean));
  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const url = new URL(origin);
      return ["http:", "https:"].includes(url.protocol) && (url.host === req.headers.host || origins.has(origin));
    } catch { return false; }
  }
  app.use((req, res, next) => {
    if (!originAllowed(req)) return res.status(403).json({ error: "Origin not allowed." });
    next();
  });
  app.use(cors((req, cb) => cb(null, { origin: originAllowed(req) && (req.headers.origin || false) })));
  app.use(express.json({ limit: "8kb" }));
  const io = new Server(server, {
    serveClient: false, maxHttpBufferSize: 8192,
    cors: { origin: true }, allowRequest: (req, cb) => cb(null, originAllowed(req))
  });
  const store = new RoomStore(dbPath);
  const games = new Map();
  const sockets = new Map();
  const lastSeen = store.lastSeen();
  for (const saved of store.all()) {
    const game = initializeChess(saved);
    if (game.clock.running) {
      // Preserve time spent while we were online. Gracefully stopped and
      // unplanned downtime both pause the match rather than flagging a player.
      updateClock(game, Math.max(lastSeen, game.clock.lastTs));
      game.clock.lastTs = now();
      store.save(game);
    }
    games.set(game.id, game);
  }
  function connected(game, seat) { return Boolean(sockets.get(game.id + ":" + seat)?.size); }
  function tryStart(game) { return startIfReady(game, connected(game, "white"), connected(game, "black"), now()); }
  function state(game, seat = null) {
    const time = now();
    const clock = clockAt(game, time);
    const p = game.pep;
    return {
      gameId: game.id, creatorColor: game.creator, revision: game.revision, serverNow: time, status: game.status, fen: game.chess.fen(),
      turn: game.chess.turn(), pgn: game.chess.pgn(), moves: game.moves, result: game.result, reason: game.reason,
      drawOffer: game.drawOffer, drawOfferCount: game.drawOfferCount, whiteTimeMs: clock.whiteMs, blackTimeMs: clock.blackMs, clock,
      players: Object.fromEntries(seats.map(s => [s, game.tokens[s] ? { connected: connected(game, s) } : null])),
      pep: {
        stake: p.stake, status: p.status, chain: p.chain, error: p.error, whiteAddressSet: !!p.whiteAddress, blackAddressSet: !!p.blackAddress,
        escrowAddress: seat ? (p[seat + "Escrow"] || null) : null,
        whiteEscrow: seat === "white" ? p.whiteEscrow : null, blackEscrow: seat === "black" ? p.blackEscrow : null,
        matchId: seat ? p.matchId : null, whiteDeposit: p.whiteDeposit, blackDeposit: p.blackDeposit, confirmedDeposits: p.confirmedDeposits,
        txIds: seat ? p.txIds : [], networkFee: p.networkFee, paymentMessage: p.paymentMessage,
        myAddress: seat ? (p[seat + "Address"] || null) : null,
        whitePending: p.whitePending || 0, blackPending: p.blackPending || 0,
        underDepositMessage: p.underDepositMessage || "", confirmations: p.confirmations || null,
        platformFeeBps: p.platformFeeBps || 0, platformFee: p.platformFee || "0",
        whiteDepositExact: p.whiteDepositExact, blackDepositExact: p.blackDepositExact, networkFeeExact: p.networkFeeExact,
        whiteExtraAmount: p.whiteExtraAmount || 0, blackExtraAmount: p.blackExtraAmount || 0,
        whiteExtraRefunded: !!p.whiteExtraRefunded, blackExtraRefunded: !!p.blackExtraRefunded
      }
    };
  }
  function broadcast(game) {
    for (const seat of seats) if (connected(game, seat)) io.to(game.id + ":" + seat).emit("state", state(game, seat));
  }
  function commit(game) {
    game.revision++;
    game.updatedAt = now();
    store.save(game);
    broadcast(game);
  }
  const escrow = escrowService({
    apiBase: options.apiBase ?? process.env.PEPCHESS_API_URL ?? "http://127.0.0.1:8001",
    token: options.serviceToken ?? process.env.PEP_SERVICE_TOKEN, fetchImpl: options.fetchImpl,
    commit, tryStart, pollMs, now
  });
  const roomById = id => {
    const game = typeof id === "string" && games.get(id.trim().toLowerCase());
    if (!game) throw new GameError(404, "Game not found.");
    return game;
  };
  const checkClock = game => {
    if (checkFlag(game, now())) {
      commit(game);
      void escrow.schedule(game, true);
      return true;
    }
    return false;
  };
  const player = (game, token) => {
    const seat = seatFor(game, token);
    if (!seat) throw new GameError(403, "A valid seat token is required.");
    return seat;
  };
  const reqSeat = (req, game) => player(game, req.get("authorization")?.replace(/^Bearer /i, "") || req.body?.token);
  function requestKey(req) {
    const key = req.get("x-request-id");
    if (!key) return null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
      throw new GameError(400, "Expected a random UUID request identifier.");
    }
    return key.toLowerCase();
  }
  function admission(game, color, token) { return { gameId: game.id, token, color, state: state(game, color) }; }
  const route = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

  app.use(["/api", "/health"], (req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  app.get("/health", route(async (_, res) => {
    res.json({ ok: true, multiplayer: true, transport: "socket", depositGameUrl, ...await escrow.health() });
  }));
  app.post("/api/games", route(async (req, res) => {
    const body = req.body || {};
    const key = requestKey(req);
    const keyedId = key && createHash("sha256").update("pep-chess:room:" + key).digest("hex").slice(0, 12);
    const existingAdmission = () => {
      const existing = key && games.get(keyedId);
      if (!existing) return null;
      const token = admissionToken(existing, existing.creator, key);
      if (seatFor(existing, token) !== existing.creator) throw new GameError(409, "Create a new room with a new request identifier.");
      return admission(existing, existing.creator, token);
    };
    let prior = existingAdmission();
    if (prior) return res.json(prior);
    const stake = stakeValue(body.stake);
    const capabilities = stake ? await escrow.health() : null;
    if (stake && !capabilities.stakingAvailable) throw new GameError(503, "The PEP wallet is offline. Free rooms are available.");
    if (stake && (Number(stake) < Number(capabilities.minStake) || Number(stake) > Number(capabilities.maxStake))) {
      throw new GameError(400, "The stake must be between " + capabilities.minStake + " and " + capabilities.maxStake + " PEP.");
    }
    if (stake && body.creatorAddress) await escrow.validateAddress(String(body.creatorAddress).trim());
    prior = existingAdmission(); // Wallet readiness may have yielded to a concurrent retry.
    if (prior) return res.json(prior);
    if (games.size >= maxRooms) throw new GameError(503, "The game server has reached its room limit.");
    let id = keyedId || randomBytes(6).toString("hex");
    while (games.has(id)) id = randomBytes(6).toString("hex");
    const { game, creator, token } = createGame(id, body, now(), clockMs, key);
    if (stake) {
      game.pep.chain = capabilities.chain;
      game.pep.platformFeeBps = capabilities.platformFeeBps || 0;
      game.pep.confirmations = capabilities.confirmations || 1;
    }
    store.save(game);
    games.set(id, game);
    res.status(201).json(admission(game, creator, token));
  }));
  app.get("/api/games/:id", route((req, res) => {
    const game = roomById(req.params.id);
    checkClock(game);
    const seat = req.headers.authorization ? reqSeat(req, game) : null;
    res.json(state(game, seat));
  }));
  app.post("/api/games/:id/join", route(async (req, res) => {
    const game = roomById(req.params.id);
    const joinAddress = game.pep.stake && typeof req.body?.address === "string" && req.body.address.trim();
    if (joinAddress) await escrow.validateAddress(joinAddress);
    const seat = other(game.creator);
    const key = requestKey(req);
    if (key && game.tokens[seat]) {
      const retryToken = admissionToken(game, seat, key);
      if (seatFor(game, retryToken) === seat) return res.json(admission(game, seat, retryToken));
    }
    if (game.status === "ended") throw new GameError(409, "This game has ended.");
    if (game.tokens[seat]) throw new GameError(409, "Both seats are taken. Reconnect with your saved seat.");
    if (stakeValue(req.body?.expectedStake) !== game.pep.stake || (req.body?.expectedChain && req.body.expectedChain !== game.pep.chain)) {
      throw new GameError(409, "Confirm this room’s stake and wallet network before joining.");
    }
    if (joinAddress && joinAddress === game.pep[game.creator + "Address"]) {
      throw new GameError(400, "Use your own payout address. That one belongs to your opponent.");
    }
    const token = issueToken(game, seat, key);
    if (joinAddress) game.pep[seat + "Address"] = joinAddress;
    game.status = game.pep.stake ? "funding" : "waiting";
    commit(game);
    void escrow.schedule(game, true);
    res.json(admission(game, seat, token));
  }));
  app.get("/api/games/:id/pep/status", route((req, res) => {
    const game = roomById(req.params.id);
    res.json(state(game, reqSeat(req, game)).pep);
  }));
  app.post("/api/games/:id/pep/create", route(async (req, res) => {
    const game = roomById(req.params.id);
    const seat = reqSeat(req, game);
    if (!game.pep.stake || !game.pep.whiteAddress || !game.pep.blackAddress) throw new GameError(409, "Both payout addresses are required.");
    if (game.status === "ended") throw new GameError(409, "This game has ended.");
    await escrow.schedule(game, true);
    res.json({ ok: !game.pep.error, pep: state(game, seat).pep });
  }));
  app.post("/api/games/:id/pep/result", route(async (req, res) => {
    const game = roomById(req.params.id);
    const seat = reqSeat(req, game);
    checkClock(game);
    if (!game.pep.matchId || game.status !== "ended" || !game.result) throw new GameError(409, "No completed result to settle.");
    const outcome = { "1-0": "white", "0-1": "black", "1/2-1/2": "draw" }[game.result];
    if (req.body?.result && req.body.result !== outcome) throw new GameError(409, "The result does not match the game.");
    await escrow.schedule(game, true);
    res.json(state(game, seat).pep);
  }));
  app.post("/api/games/:id/pep/abort", route(async (req, res) => {
    const game = roomById(req.params.id);
    const seat = reqSeat(req, game);
    if (!game.pep.stake) throw new GameError(409, "This room is free.");
    checkClock(game);
    if (game.reason !== "aborted") {
      takeAction(game, seat, "abort", {}, now());
      commit(game);
    }
    await escrow.schedule(game, true);
    res.json(state(game, seat).pep);
  }));
  app.use("/api", (_, res) => res.status(404).json({ error: "Unknown API route." }));
  const dist = path.resolve(options.distPath || path.join(__dirname, "..", "dist"));
  app.use(express.static(dist, { index: false, dotfiles: "deny" }));
  app.get(["/", "/room/:id", "/play", "/play/:id"], (req, res, next) => {
    const entry = path.join(dist, "index.html");
    if (fs.existsSync(entry)) return res.sendFile(entry);
    next();
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof GameError) return res.status(err.status).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON." });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "Request is too large." });
    console.error("Game request failed:", err.message);
    return res.status(500).json({ error: "The game request could not be saved." });
  });

  function unbind(socket) {
    const { gameId, seat } = socket.data;
    if (!gameId) return;
    const key = gameId + ":" + seat;
    const members = sockets.get(key);
    members?.delete(socket.id);
    if (!members?.size) sockets.delete(key);
    socket.leave(key);
    delete socket.data.gameId;
    delete socket.data.seat;
    const game = games.get(gameId);
    if (game) broadcast(game);
  }
  io.on("connection", socket => {
    const handle = fn => (raw, ack) => {
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      const reply = typeof raw === "function" ? raw : ack;
      try {
        const result = fn(body);
        if (typeof reply === "function") reply({ ok: true, ...result });
      } catch (err) {
        const error = err instanceof GameError ? err.message : "The game operation could not be saved.";
        if (!(err instanceof GameError)) console.error("Socket action failed:", err.message);
        socket.emit("error_msg", { error });
        if (typeof reply === "function") reply({ ok: false, error });
      }
    };
    socket.on("join_game", handle(body => {
      const game = roomById(body.gameId);
      const seat = player(game, body.token);
      if (socket.data.gameId !== game.id || socket.data.seat !== seat) {
        unbind(socket);
        const key = game.id + ":" + seat;
        if (!sockets.has(key)) sockets.set(key, new Set());
        sockets.get(key).add(socket.id);
        socket.join(key);
        socket.data.gameId = game.id;
        socket.data.seat = seat;
      }
      if (tryStart(game)) commit(game);
      checkClock(game);
      const payload = { seat, state: state(game, seat) };
      socket.emit("joined", payload);
      broadcast(game);
      return payload;
    }));
    // Payout addresses are checked with the wallet before they are stored.
    socket.on("set_pep_info", async (raw, ack) => {
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      const reply = typeof ack === "function" ? ack : null;
      try {
        const game = roomById(socket.data.gameId);
        const address = typeof body.address === "string" ? body.address.trim() : "";
        if (game.pep.stake && address) await escrow.validateAddress(address);
        takeAction(game, socket.data.seat, "set_pep_info", { ...body, address }, now());
        commit(game);
        void escrow.schedule(game, true);
        reply?.({ ok: true });
      } catch (err) {
        const error = err instanceof GameError ? err.message : "The payout address could not be saved.";
        if (!(err instanceof GameError)) console.error("Address update failed:", err.message);
        socket.emit("error_msg", { error });
        reply?.({ ok: false, error });
      }
    });
    const actions = ["move", "offer_draw", "accept_draw", "decline_draw", "resign", "abort"];
    for (const event of actions) socket.on(event, handle(body => {
      const game = roomById(socket.data.gameId);
      checkClock(game);
      if (body.revision != null && body.revision !== game.revision) throw new GameError(409, "The position changed. Try again.");
      takeAction(game, socket.data.seat, event, body, now());
      commit(game);
      void escrow.schedule(game, true);
    }));
    socket.on("disconnect", () => unbind(socket));
  });
  function tick() {
    const time = now();
    if (Array.from(games.values()).some(game => game.clock.running)) store.heartbeat(time);
    for (const game of games.values()) {
      // Remove unused free rooms only. Paid-room records (including refunds)
      // are evidence needed to recover and reconcile after outages.
      if (!game.pep.stake && !game.clock.running && !connected(game, "white") && !connected(game, "black") &&
          time - game.updatedAt > 7 * 86400000) {
        store.remove(game.id);
        games.delete(game.id);
        continue;
      }
      if (!checkClock(game) && game.clock.running) broadcast(game);
      void escrow.schedule(game);
    }
  }
  const timer = setInterval(tick, tickMs);
  timer.unref();
  let closing;
  function close() {
    if (!closing) closing = (async () => {
      clearInterval(timer);
      await new Promise(resolve => io.close(resolve));
      await escrow.stop();
      store.heartbeat(now());
      store.close();
    })();
    return closing;
  }
  return { server, close, tick };
}

if (require.main === module) {
  const instance = createServer();
  const port = Number(process.env.PORT || 4000);
  instance.server.listen(port, process.env.HOST || "0.0.0.0", () => console.log("PEP Chess listening on port " + port));
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { void instance.close(); });
}
module.exports = { createServer };
