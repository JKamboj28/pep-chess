"use strict";
// Optional full-stack acceptance test. Spawns isolated regtest wallets and a
// loopback FastAPI service. Never reads a user's wallet, config or RPC credentials.
const assert = require("node:assert/strict");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { io } = require("socket.io-client");
const { createServer } = require("../index");
const exec = promisify(execFile);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function eventually(fn, message, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; }
    catch (err) { last = err; }
    await delay(150);
  }
  throw new Error(message + (last ? " (" + last.message + ")" : ""));
}
async function unusedPort() {
  const s = net.createServer();
  await new Promise((ok, reject) => s.once("error", reject).listen(0, "127.0.0.1", ok));
  const port = s.address().port;
  await new Promise(ok => s.close(ok));
  return port;
}

async function main() {
  const bins = process.env.PEPECOIN_BIN_DIR;
  if (!bins) throw Error("Set PEPECOIN_BIN_DIR to the Pepecoin Core 1.1 directory containing pepecoind and pepecoin-cli.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pep-chess-chain-"));
  const processes = [], clients = [];
  let gameServer;
  function run(bin, args, options) {
    const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], ...options });
    let errText = "";
    proc.stderr.on("data", chunk => { errText = (errText + chunk).slice(-2000); });
    proc.on("error", error => { errText += error.message; });
    proc.once("exit", code => { if (code) console.error(path.basename(bin), "exited", code, errText); });
    processes.push(proc);
    return proc;
  }
  async function wallet(name, peer) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { mode: 0o700 });
    const rpc = await unusedPort(), p2p = await unusedPort();
    const args = ["-regtest", "-datadir=" + dir, "-rpcport=" + rpc];
    run(path.join(bins, "pepecoind"), [...args, "-server=1", "-listen=1", "-bind=127.0.0.1", "-rpcbind=127.0.0.1", "-port=" + p2p,
      "-dnsseed=0", "-discover=0", "-listenonion=0", "-upnp=0", "-connect=" + (peer ? "127.0.0.1:" + peer : "0")]);
    async function cli(method, ...params) {
      const { stdout } = await exec(path.join(bins, "pepecoin-cli"), [...args, method, ...params.map(String)], { timeout: 10000 });
      const text = stdout.trim();
      try { return JSON.parse(text); } catch { return text; }
    }
    await eventually(async () => (await cli("getblockchaininfo")).chain === "regtest", "regtest node did not start");
    return { cli, dir, p2p, rpc };
  }

  try {
    const operator = await wallet("operator");
    const players = await wallet("players", operator.p2p);
    await eventually(async () => (await players.cli("getconnectioncount")) >= 1, "Regtest peers did not connect");
    await players.cli("generate", "125");
    await eventually(async () => (await operator.cli("getblockcount")) === 125, "Operator did not sync");
    const whiteAddr = await players.cli("getnewaddress", "white");
    const blackAddr = await players.cli("getnewaddress", "black");
    const serviceToken = randomBytes(32).toString("hex"), apiPort = await unusedPort();
    const apiBase = "http://127.0.0.1:" + apiPort;
    const backend = path.resolve(__dirname, "../../pep-chess-backend");
    run(process.env.PYTHON || "python3", ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
      cwd: backend, env: { ...process.env, PEP_CHAIN: "regtest", PEP_RPC_COOKIE: path.join(operator.dir, "regtest", ".cookie"),
        PEP_RPC_URL: "http://127.0.0.1:" + operator.rpc, PEP_DB_PATH: path.join(tmp, "escrow.sqlite"), PEP_SERVICE_TOKEN: serviceToken }
    });
    await eventually(async () => (await (await fetch(apiBase + "/health")).json()).ok, "Isolated wallet service unavailable");
    gameServer = createServer({ dbPath: path.join(tmp, "rooms.sqlite"), serviceToken, apiBase, tickMs: 200, pollMs: 350 });
    await new Promise(ok => gameServer.server.listen(0, "127.0.0.1", ok));
    const base = "http://127.0.0.1:" + gameServer.server.address().port;

    async function request(route, body, token) {
      const r = await fetch(base + route, { method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await r.json();
      assert.ok(r.ok, JSON.stringify(data));
      return data;
    }
    async function connect(room) {
      const s = io(base, { transports: ["websocket"], forceNew: true, reconnection: false });
      clients.push(s);
      const joined = await s.timeout(2000).emitWithAck("join_game", { gameId: room.gameId, token: room.token });
      assert.equal(joined.ok, true);
      return async (event, body = {}) => {
        const result = await s.timeout(2000).emitWithAck(event, body);
        assert.equal(result.ok, true, JSON.stringify(result));
      };
    }
    const health = await request("/health");
    assert.equal(health.chain, "regtest");
    assert.equal(health.stakingAvailable, true);
    const host = await request("/api/games", { stake: "2", creatorAddress: whiteAddr });
    const route = "/api/games/" + host.gameId;
    const guest = await request(route + "/join", { expectedStake: "2", expectedChain: "regtest" });
    const white = await connect(host), black = await connect(guest);
    await black("set_pep_info", { address: blackAddr });
    const own = () => request(route, undefined, host.token);
    const theirs = () => request(route, undefined, guest.token);
    const deposit = await eventually(async () => (await own()).pep.escrowAddress, "Create did not produce an escrow address");
    const blackEscrow = (await theirs()).pep.escrowAddress;
    assert.notEqual(deposit, blackEscrow);
    await players.cli("sendtoaddress", deposit, "2");
    await players.cli("sendtoaddress", blackEscrow, "2");
    await players.cli("generate", "1");
    await eventually(async () => (await own()).status === "playing", "Confirmed deposits did not unlock play");
    for (const [action, from, to] of [[white,"f2","f3"],[black,"e7","e5"],[white,"g2","g4"],[black,"d8","h4"]]) {
      await action("move", { from, to });
    }
    const settled = await eventually(async () => {
      const state = await own();
      return state.pep.status === "settled" && state;
    }, "Checkmate did not settle");
    assert.equal(settled.result, "0-1");
    assert.equal(settled.reason, "checkmate");
    assert.equal(settled.pep.txIds.length, 1);
    // Wait for relay before mining the transaction into a players' block.
    const txid = settled.pep.txIds[0];
    await eventually(async () => (await players.cli("getrawmempool")).includes(txid), "Settlement did not reach player wallet");
    await players.cli("generate", "1");
    const blackPaid = await players.cli("getreceivedbyaddress", blackAddr, "1");
    const whitePaid = await players.cli("getreceivedbyaddress", whiteAddr, "1");
    assert.equal(whitePaid, 0);
    assert.equal(Math.round((blackPaid + Number(settled.pep.networkFee)) * 1e8), 4e8);
    // Replay the HTTP operation and ensure the ledger reports the same payment.
    const again = await request(route + "/pep/result", { token: host.token, result: "black" });
    assert.deepEqual(again.txIds, [txid]);
    console.log(JSON.stringify({ chain: health.chain, deposits: [2,2], result: settled.result, reason: settled.reason,
      transactions: again.txIds.length, confirmations: (await players.cli("gettransaction", txid)).confirmations,
      winnerReceived: blackPaid, loserReceived: whitePaid, networkFee: settled.pep.networkFee }));
  } finally {
    clients.forEach(client => client.disconnect());
    if (gameServer) await gameServer.close();
    await Promise.all(processes.reverse().map(async p => {
      if (p.exitCode !== null || p.signalCode) return;
      p.kill("SIGTERM");
      await new Promise(resolve => {
        const t = setTimeout(() => { p.kill("SIGKILL"); }, 5000);
        p.once("close", () => { clearTimeout(t); resolve(); });
      });
    }));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
