"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { io } = require("socket.io-client");
const { Chess } = require("chess.js");
const { createServer } = require("../index");
const { canMate, stakeValue } = require("../game");

const whiteAddress = "P" + "A".repeat(33);
const blackAddress = "P" + "B".repeat(33);
const serviceToken = "secret-for-tests-only";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(predicate) {
  for (let i = 0; i < 160; i++) {
    const result = await predicate();
    if (result) return result;
    await delay(10);
  }
  assert.fail("Expected condition did not become true");
}

async function start(t, add = {}) {
  let time = add.startTime || 1700000000000;
  const server = createServer({ dbPath: ":memory:", serviceToken: "", now: () => time, tickMs: 3600000, pollMs: 1, ...add });
  await new Promise(resolve => server.server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.server.address().port;
  const clients = [];
  let closed = false;
  async function stop() {
    if (closed) return;
    closed = true;
    clients.forEach(client => client.disconnect());
    await server.close();
  }
  t.after(stop);
  async function call(route, body, token, extraHeaders = {}) {
    const response = await fetch(base + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  async function connect(room, token = room.token) {
    const client = io(base, { transports: ["websocket"], forceNew: true, reconnection: false });
    clients.push(client);
    const result = await client.timeout(2000).emitWithAck("join_game", { gameId: room.gameId, token });
    return { client, result, act: (event, data = {}) => client.timeout(2000).emitWithAck(event, data) };
  }
  return {
    ...server, stop, base, call, connect, time: () => time, advance: delta => { time += delta; server.tick(); },
    room: async body => {
      const answer = await call("/api/games", body || {});
      assert.equal(answer.status, 201, JSON.stringify(answer));
      return answer.data;
    },
    join: async (id, expectedStake) => {
      const answer = await call("/api/games/" + id + "/join", { expectedStake });
      assert.equal(answer.status, 200, JSON.stringify(answer));
      return answer.data;
    },
    snapshot: async (room, privateView = true) => (await call("/api/games/" + room.gameId, undefined, privateView ? room.token : undefined)).data
  };
}

function wallet() {
  const wallet = { ready: false, lostResponse: false, createKeys: [], resultRequests: [], abortRequests: [], transfers: 0, status: "waiting_for_deposits", chain: "regtest" };
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  wallet.fetch = async (url, req) => {
    assert.equal(req.headers.Authorization, "Bearer " + serviceToken);
    const route = new URL(url).pathname;
    const body = req.body ? JSON.parse(req.body) : {};
    if (route === "/health") return json({ ok: true, chain: wallet.chain });
    if (route === "/api/validate-address") return json({ valid: !String(body.address).includes("bad"), chain: wallet.chain });
    if (route === "/api/matches") {
      if (wallet.blockCreate) await wallet.blockCreate;
      wallet.createKeys.push(body.external_id);
      if (wallet.invalid) return json({ detail: "Invalid payout address for this chain." }, 422);
      assert.ok(body.white_address && body.black_address && body.external_id);
      wallet.stake = body.stake;
      return json({ matchId: "escrow-id", status: wallet.status, whiteEscrow: "white-private-escrow", blackEscrow: "black-private-escrow" });
    }
    if (route === "/api/matches/escrow-id") {
      const amount = wallet.ready ? Number(wallet.stake) : 0;
      return json({ status: wallet.ready ? "ready_to_play" : "waiting_for_deposits", confirmedDeposits: wallet.ready ? 2 : 0, whiteDeposit: amount, blackDeposit: amount });
    }
    if (route.endsWith("/result")) {
      wallet.resultRequests.push(body.result);
      if (!wallet.transfers) wallet.transfers++;
      if (wallet.lostResponse) {
        wallet.lostResponse = false;
        throw Error("Response lost after wallet had received the command");
      }
      wallet.status = "settled";
      return json({ status: "settled", txIds: ["test-transaction"], networkFee: 0.01 });
    }
    if (route.endsWith("/abort")) {
      wallet.abortRequests.push(body);
      return json({ status: "aborted", txIds: ["test-refund"] });
    }
    throw Error("Unexpected endpoint: " + route);
  };
  return wallet;
}

test("free game, server-owned turns and moves, private seats, simultaneous tabs, mate and PGN", async t => {
  const s = await start(t);
  const health = await s.call("/health");
  assert.equal(health.data.multiplayer, true);
  assert.equal(health.data.stakingAvailable, false);
  const host = await s.room({ colorPref: "black", timeMs: 60000, incrementMs: 1000 });
  const black = await s.connect(host);
  assert.equal(black.result.seat, "black");
  const bad = await s.connect(host, "bad");
  assert.equal(bad.result.ok, false);
  assert.equal((await bad.act("move", { from: "e2", to: "e4" })).ok, false);
  assert.equal((await s.snapshot(host)).players.white, null);
  const other = await s.join(host.gameId);
  assert.equal(other.color, "white");
  const white = await s.connect(other);
  assert.equal((await s.call("/api/games/" + host.gameId + "/join", {})).status, 409);
  const duplicate = await s.connect(other);
  duplicate.client.disconnect();
  await delay(20);
  assert.equal((await s.snapshot(host)).players.white.connected, true);
  assert.equal((await black.act("move", { from: "e7", to: "e5" })).ok, false);
  assert.equal((await white.act("move", { from: "f2", to: "f6" })).ok, false);
  s.advance(5000);
  for (const [actor, from, to] of [[white,"f2","f3"],[black,"e7","e5"],[white,"g2","g4"],[black,"d8","h4"]]) {
    assert.equal((await actor.act("move", { from, to })).ok, true);
  }
  const end = await s.snapshot(host);
  assert.equal(end.status, "ended");
  assert.equal(end.reason, "checkmate");
  assert.equal(end.result, "0-1");
  assert.equal(end.clock.running, false);
  assert.equal(end.clock.whiteMs, 57000);
  assert.equal(end.moves.at(-1).san, "Qh4#");
  const replay = new Chess();
  replay.loadPgn(end.pgn);
  assert.equal(replay.fen(), end.fen);
  assert.equal(replay.getHeaders().Result, end.result);
  assert.equal((await white.act("abort")).ok, false);
});

test("initial funding holds both clocks, keeps seat escrow private, and automatically settles the authoritative winner across transport loss", async t => {
  const w = wallet(), s = await start(t, { serviceToken, fetchImpl: w.fetch });
  const host = await s.room({ stake: "1.12", creatorAddress: whiteAddress, timeMs: 60000 });
  assert.equal((await s.call("/api/games/" + host.gameId + "/join", {})).status, 409);
  assert.equal((await s.call("/api/games/" + host.gameId + "/join", { expectedStake: "1", expectedChain: "main" })).status, 409);
  const guest = await s.join(host.gameId, "1.12"), white = await s.connect(host), black = await s.connect(guest);
  const url = "/api/games/" + host.gameId;
  s.advance(600000);
  assert.equal((await s.snapshot(host)).status, "funding");
  assert.equal((await s.snapshot(host)).clock.whiteMs, 60000);
  assert.equal((await white.act("move", { from: "e2", to: "e4" })).ok, false);
  assert.equal((await black.act("resign")).ok, false);
  assert.equal((await black.act("set_pep_info", { stake: "9", address: blackAddress })).ok, false);
  assert.equal((await black.act("set_pep_info", { address: whiteAddress })).ok, false);
  assert.equal((await black.act("set_pep_info", { address: blackAddress })).ok, true);
  await until(async () => (await s.snapshot(host)).pep.status === "waiting_for_deposits");
  assert.equal(w.stake, "1.12");
  assert.deepEqual(w.createKeys, [host.gameId]);
  const own = (await s.snapshot(host)).pep, theirs = (await s.snapshot(guest)).pep, publicState = await s.snapshot(host, false);
  assert.equal(own.escrowAddress, "white-private-escrow");
  assert.equal(own.blackEscrow, null);
  assert.equal(theirs.escrowAddress, "black-private-escrow");
  assert.equal(publicState.pep.escrowAddress, null);
  assert.equal(publicState.pep.matchId, null);
  assert.equal(JSON.stringify(publicState).includes(whiteAddress), false);
  assert.equal(JSON.stringify(publicState).includes(host.token), false);
  assert.equal((await s.call(url + "/pep/status")).status, 403);
  assert.equal((await s.call(url + "/pep/result", { token: host.token, result: "white" })).status, 409);
  assert.equal(w.resultRequests.length, 0);
  assert.equal((await black.act("set_pep_info", { address: blackAddress })).ok, false);
  w.ready = true;
  s.advance(5000);
  await until(async () => (await s.snapshot(host)).status === "playing");
  assert.equal((await s.snapshot(host)).pep.confirmedDeposits, 2);
  assert.equal((await s.call(url + "/pep/abort", { token: host.token })).status, 409);
  assert.equal((await white.act("move", { from: "e2", to: "e4" })).ok, true);
  w.lostResponse = true;
  white.client.disconnect();
  assert.equal((await black.act("resign")).ok, true);
  await until(async () => (await s.snapshot(guest)).pep.error);
  let pending = await s.snapshot(guest);
  assert.equal(pending.result, "1-0");
  assert.equal(pending.pep.status, "settling");
  assert.equal((await s.call(url + "/pep/result", { token: guest.token, result: "black" })).status, 409);
  s.advance(5100);
  await until(async () => (await s.snapshot(guest)).pep.status === "settled");
  pending = await s.snapshot(guest);
  assert.equal(pending.pep.error, null);
  assert.deepEqual(pending.pep.txIds, ["test-transaction"]);
  const receipt = await s.call(url + "/pep/status", undefined, guest.token);
  assert.equal(receipt.status, 200);
  assert.deepEqual(receipt.data.txIds, ["test-transaction"]);
  assert.equal(receipt.data.networkFee, 0.01);
  assert.deepEqual(w.resultRequests, ["white","white"]);
  assert.equal(w.transfers, 1);
  assert.equal((await s.call(url + "/pep/result", { token: guest.token, result: "white" })).status, 200);
  assert.equal(w.resultRequests.length, 2);
});

test("pre-play cancellation during escrow creation recovers and refunds; post-close clients cannot claim seats", async t => {
  const w = wallet(), s = await start(t, { serviceToken, fetchImpl: w.fetch });
  let unlock;
  w.blockCreate = new Promise(resolve => { unlock = resolve; });
  const h = await s.room({ stake: "7", creatorAddress: whiteAddress });
  const g = await s.join(h.gameId, "7"), black = await s.connect(g), white = await s.connect(h);
  await black.act("set_pep_info", { address: blackAddress });
  await until(async () => (await s.snapshot(h)).pep.status === "creating");
  await white.act("abort");
  assert.equal((await s.snapshot(h)).reason, "aborted");
  unlock();
  await until(async () => (await s.snapshot(h)).pep.status === "aborted");
  assert.equal(w.abortRequests.length, 1);
  assert.equal(w.resultRequests.length, 0);
  assert.equal((await s.call("/api/games/" + h.gameId + "/join", {})).status, 409);
});

test("recoverable address errors unlock fields; funded games cannot be created while wallet is unavailable", async t => {
  const none = await start(t);
  assert.equal((await none.call("/api/games", { stake: "1" })).status, 503);
  for (const stake of ["-1", "0.5", "NaN", "1e2", "10000000.01", "1.000000001", "1.123"]) assert.throws(() => stakeValue(stake));
  assert.equal(stakeValue("12.5"), "12.5");
  const w = wallet(), s = await start(t, { serviceToken, fetchImpl: w.fetch });
  w.invalid = true;
  const h = await s.room({ stake: "1", creatorAddress: whiteAddress });
  const g = await s.join(h.gameId, "1"), black = await s.connect(g);
  await black.act("set_pep_info", { address: blackAddress });
  await until(async () => (await s.snapshot(g)).pep.error?.includes("Invalid payout"));
  w.invalid = false;
  assert.equal((await black.act("set_pep_info", { address: blackAddress })).ok, true);
  await until(async () => (await s.snapshot(g)).pep.status === "waiting_for_deposits");
  assert.equal(w.createKeys.length, 2);
  assert.equal(w.createKeys[0], w.createKeys[1]);
});

test("room restart restores seat, turn, SAN, draw offer and clock without charging service downtime", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pond-room-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dbPath = path.join(tmp, "rooms.sqlite");
  const first = await start(t, { dbPath });
  const h = await first.room({ timeMs: 60000 });
  const g = await first.join(h.gameId), white = await first.connect(h), black = await first.connect(g);
  await white.act("move", { from: "e2", to: "e4" });
  first.advance(5000);
  await black.act("offer_draw");
  assert.throws(() => createServer({ dbPath }), /another game server/i);
  const before = await first.snapshot(h);
  await first.stop();
  const second = await start(t, { dbPath, startTime: first.time() + 600000 });
  const after = await second.snapshot(h);
  assert.equal(after.clock.blackMs, before.clock.blackMs);
  assert.equal(after.status, "playing");
  assert.equal(after.turn, "b");
  assert.equal(after.drawOffer, "black");
  assert.equal(after.players.white.connected, false);
  const restored = await second.connect(h);
  assert.equal(restored.result.seat, "white");
  assert.equal((await restored.act("accept_draw")).ok, true);
  const final = await second.snapshot(g);
  assert.equal(final.reason, "agreed draw");
  assert.equal(final.result, "1/2-1/2");
  assert.equal(final.moves[0].san, "e4");
});

test("terminal flag beats late resignation, draw response and move; material counts the prospective winner", async t => {
  const s = await start(t);
  const h = await s.room({ timeMs: 1000 }), g = await s.join(h.gameId);
  const white = await s.connect(h), black = await s.connect(g);
  await black.act("offer_draw");
  s.advance(1100);
  assert.equal((await white.act("accept_draw")).ok, false);
  assert.equal((await black.act("resign")).ok, false);
  const end = await s.snapshot(h);
  assert.equal(end.result, "0-1");
  assert.equal(end.reason, "timeout");
  assert.equal(end.clock.whiteMs, 0);
  assert.equal(canMate(new Chess("8/8/8/8/8/k7/7p/K7 w - - 0 1"), "w"), false);
  assert.equal(canMate(new Chess("8/8/8/8/8/k7/7p/KB6 w - - 0 1"), "w"), true);
  assert.equal(canMate(new Chess("8/8/8/8/8/k7/8/KN6 w - - 0 1"), "w"), false);
});


test("a retried create or join with the same request ID recovers the same seat; a different key does not", async t => {
  const { randomUUID } = require("node:crypto");
  const s = await start(t);
  const headers = { "X-Request-Id": randomUUID() };
  const first = await s.call("/api/games", {}, null, headers);
  const retry = await s.call("/api/games", {}, null, headers);
  assert.equal(first.data.gameId, retry.data.gameId);
  assert.equal(first.data.token, retry.data.token);
  const joinHeaders = { "X-Request-Id": randomUUID() };
  const join = "/api/games/" + first.data.gameId + "/join";
  const guest = await s.call(join, {}, null, joinHeaders);
  const next = await s.call(join, {}, null, joinHeaders);
  assert.ok(guest.data.token);
  assert.equal(guest.data.token, next.data.token);
  assert.equal((await s.call(join, {}, null, headers)).status, 409);
});


test("the optional operator link does not override the local wallet's health, network or limits", async t => {
  const w = wallet();
  const game = await start(t, { serviceToken, fetchImpl:w.fetch, depositGameUrl:"https://play.chesspond.co.nz/" });
  const health = (await game.call("/health")).data;
  assert.equal(health.depositGameUrl,"https://play.chesspond.co.nz");
  assert.equal(health.stakingAvailable,true);
  assert.equal(health.chain,"regtest");
  assert.equal(health.confirmations,1);
  assert.equal(health.minStake,"1");
  assert.equal(health.maxStake,"10000000");
  const invalid = await start(t, { depositGameUrl:"https://play.chesspond.co.nz/?token=NEVER-ECHO-THIS" });
  const unavailable = (await invalid.call("/health")).data;
  assert.equal(unavailable.depositGameUrl,null);
  assert.equal(unavailable.stakingAvailable,false);
  assert.equal(JSON.stringify(unavailable).includes("NEVER-ECHO"),false);
});
