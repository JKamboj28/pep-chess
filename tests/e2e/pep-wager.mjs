// Full PEP wager in two real browsers against isolated Pepecoin Core regtest
// nodes, the FastAPI escrow service and the game server:
//   create -> join (with an invalid address first) -> partial + over deposits
//   -> unconfirmed display -> confirmations unlock the board -> checkmate
//   -> automatic payout to the winner + overpayment refund, checked on chain.
//
//   PEPECOIN_BIN_DIR=/path/to/bin PYTHON=/path/to/venv/python node tests/e2e/pep-wager.mjs
//
// Never touches a real wallet: both nodes use fresh temporary directories.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { createServer } = require("../../mp-server/index.js");
const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS_DIR;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, message, timeout = 45000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await delay(200);
  }
  throw new Error(message + (last ? " (" + last.message + ")" : ""));
}
async function freePort() {
  const s = net.createServer();
  await new Promise((ok, no) => s.once("error", no).listen(0, "127.0.0.1", ok));
  const p = s.address().port;
  await new Promise((ok) => s.close(ok));
  return p;
}

const bins = process.env.PEPECOIN_BIN_DIR;
if (!bins) throw new Error("Set PEPECOIN_BIN_DIR to a Pepecoin Core 1.1 bin directory.");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pep-wager-"));
const procs = [];
function run(bin, args, opts) {
  const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], ...opts });
  let err = "";
  p.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
  p.once("exit", (code) => code && console.error(path.basename(bin), "exited", code, err));
  procs.push(p);
  return p;
}
async function node(name, peer) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  const rpc = await freePort();
  const p2p = await freePort();
  const args = ["-regtest", "-datadir=" + dir, "-rpcport=" + rpc];
  run(path.join(bins, "pepecoind"), [...args, "-server=1", "-listen=1", "-bind=127.0.0.1", "-rpcbind=127.0.0.1", "-port=" + p2p,
    "-dnsseed=0", "-discover=0", "-listenonion=0", "-upnp=0", "-connect=" + (peer ? "127.0.0.1:" + peer : "0")]);
  const cli = async (method, ...params) => {
    const { stdout } = await exec(path.join(bins, "pepecoin-cli"), [...args, method, ...params.map(String)], { timeout: 10000 });
    const t = stdout.trim();
    try {
      return JSON.parse(t);
    } catch {
      return t;
    }
  };
  await eventually(async () => (await cli("getblockchaininfo")).chain === "regtest", name + " did not start");
  return { cli, dir, rpc, p2p };
}

let browser, game;
try {
  const operator = await node("operator");
  const players = await node("players", operator.p2p);
  await eventually(async () => (await players.cli("getconnectioncount")) >= 1, "peers did not connect");
  await players.cli("generate", 125);
  await eventually(async () => (await operator.cli("getblockcount")) === 125, "operator did not sync");
  const mine = async () => {
    const pool = await operator.cli("getrawmempool");
    await eventually(async () => {
      const mp = await players.cli("getrawmempool");
      return pool.every((t) => mp.includes(t));
    }, "mempool relay");
    await players.cli("generate", 1);
    const h = await players.cli("getblockcount");
    await eventually(async () => (await operator.cli("getblockcount")) === h, "operator sync");
  };
  const whiteAddr = await players.cli("getnewaddress", "white-payout");
  const blackAddr = await players.cli("getnewaddress", "black-payout");

  const token = randomBytes(32).toString("hex");
  const apiPort = await freePort();
  run(process.env.PYTHON || "python3", ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
    cwd: path.resolve(here, "../../pep-chess-backend"),
    env: { ...process.env, PEP_CHAIN: "regtest", PEP_RPC_COOKIE: path.join(operator.dir, "regtest", ".cookie"),
      PEP_RPC_URL: "http://127.0.0.1:" + operator.rpc, PEP_DB_PATH: path.join(tmp, "escrow.sqlite"), PEP_SERVICE_TOKEN: token },
  });
  const apiBase = "http://127.0.0.1:" + apiPort;
  await eventually(async () => (await (await fetch(apiBase + "/health")).json()).ok, "escrow service unavailable");
  game = createServer({ dbPath: path.join(tmp, "rooms.sqlite"), serviceToken: token, apiBase, tickMs: 200, pollMs: 400 });
  await new Promise((ok) => game.server.listen(0, "127.0.0.1", ok));
  const base = "http://127.0.0.1:" + game.server.address().port;

  browser = await chromium.launch();
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(() => (window.__pondSoundLog = true));
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/");
    return { page, errors };
  };
  const snap = async (page, name) => shots && page.screenshot({ path: path.join(shots, name + ".png"), fullPage: true });

  // White creates the PEP room
  const A = await open();
  await A.page.waitForSelector(".mode-card.pep .tag.live");
  await A.page.click(".mode-card.pep");
  await A.page.fill('.pep-setup input[inputmode="decimal"]', "2.005");
  assert.match(await A.page.textContent(".pep-setup small"), /2 decimal/);
  assert.ok(await A.page.locator("button.primary.full:disabled").count(), "3-decimal stake is refused");
  await A.page.fill('.pep-setup input[inputmode="decimal"]', "2");
  await A.page.fill('.pep-setup label:nth-of-type(2) input', whiteAddr);
  await A.page.click(".tc-grid button:has-text('5+0')");
  await A.page.click(".color-btn.w");
  await snap(A.page, "pep-1-setup");
  await A.page.click("button.primary.full");
  await A.page.waitForSelector(".challenge .invite input");
  const link = await A.page.inputValue(".invite input");
  await snap(A.page, "pep-2-waiting");

  // Black joins: first with a bad address, then correctly
  const B = await open();
  await B.page.goto(link);
  await B.page.waitForSelector(".join-preview");
  assert.match(await B.page.textContent(".join-preview"), /PEP wager: 2 PEP each/);
  await B.page.fill(".join-preview input", "PnotARealPepecoinAddress11111");
  await B.page.click(".join-preview button.primary");
  await B.page.waitForSelector("dialog .bad");
  assert.match(await B.page.textContent("dialog .bad"), /not a valid Pepecoin/);
  await B.page.fill(".join-preview input", blackAddr);
  await B.page.click(".join-preview button.primary");

  // Both get their own deposit address
  const depositOf = async (p) => {
    await p.waitForSelector(".deposit-box .addr.big", { timeout: 30000 });
    return (await p.textContent(".deposit-box .addr.big")).trim();
  };
  const whiteEscrow = await depositOf(A.page);
  const blackEscrow = await depositOf(B.page);
  assert.notEqual(whiteEscrow, blackEscrow);
  assert.notEqual(whiteEscrow, whiteAddr);
  assert.match(await A.page.textContent(".address-box"), new RegExp(whiteAddr));
  await snap(A.page, "pep-3-deposit");

  // White overpays, Black pays half first
  await players.cli("sendtoaddress", whiteEscrow, "2.5");
  await players.cli("sendtoaddress", blackEscrow, "1");
  await eventually(async () => /Unconfirmed/.test(await B.page.textContent(".slot.black")), "unconfirmed deposit not shown");
  await snap(B.page, "pep-4-unconfirmed");
  await mine();
  await eventually(async () => /Still needed\s*1/.test(await B.page.textContent(".slot.black")), "outstanding amount not shown");
  await players.cli("sendtoaddress", blackEscrow, "1");
  // Mine until the overpayment refund and the retained stakes confirm and play starts.
  await eventually(async () => {
    if (await A.page.locator("cg-board").count()) return true;
    await mine();
    return false;
  }, "board did not unlock", 90000);
  await B.page.waitForSelector("cg-board");
  await snap(A.page, "pep-5-playing");
  assert.match(await A.page.textContent(".pep-panel"), /Overpaid/);

  // Fool's mate: Black wins
  const sq = async (page, key) => {
    const box = await page.locator("cg-board").boundingBox();
    const flipped = await page.locator(".cg-wrap").evaluate((el) => el.classList.contains("orientation-black"));
    const f = key.charCodeAt(0) - 97;
    const r = Number(key[1]) - 1;
    return { x: box.x + ((flipped ? 7 - f : f) + 0.5) * (box.width / 8), y: box.y + ((flipped ? r : 7 - r) + 0.5) * (box.height / 8) };
  };
  const click = async (page, k) => {
    const p = await sq(page, k);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await delay(40);
    await page.mouse.up();
    await delay(70);
  };
  const plies = (p) => p.evaluate(() => document.querySelectorAll(".moves-grid .mv:not(.empty)").length);
  let n = 0;
  for (const [who, a, b] of [[A, "f2", "f3"], [B, "e7", "e5"], [A, "g2", "g4"], [B, "d8", "h4"]]) {
    await eventually(async () => (await plies(who.page)) === n, "turn sync");
    await click(who.page, a);
    await click(who.page, b);
    n++;
  }
  await B.page.waitForSelector(".end-card");
  assert.match(await B.page.textContent(".end-card"), /You won/);
  await eventually(async () => /PEP paid out/.test(await B.page.textContent(".end-card")), "settlement not shown", 60000);
  await snap(B.page, "pep-6-settled");
  await mine();
  const blackPaid = Number(await players.cli("getreceivedbyaddress", blackAddr, 1));
  const whitePaid = Number(await players.cli("getreceivedbyaddress", whiteAddr, 1));
  // Winner: both 2 PEP stakes minus the network fee. White: the 0.5 overpayment minus its fee.
  assert.ok(blackPaid > 3.99 && blackPaid < 4, "winner paid " + blackPaid);
  assert.ok(whitePaid > 0.49 && whitePaid < 0.5, "overpayment refunded " + whitePaid);
  const sounds = await B.page.evaluate(() => window.__pondSounds);
  assert.ok(sounds.includes("checkmate") && sounds.includes("victory"), sounds.join(","));
  assert.deepEqual(A.errors, []);
  assert.deepEqual(B.errors, []);
  console.log(JSON.stringify({ ok: true, stake: 2, winnerReceived: blackPaid, overpaymentRefund: whitePaid }));
} finally {
  await browser?.close();
  if (game) await game.close();
  await Promise.all(procs.reverse().map(async (p) => {
    if (p.exitCode !== null || p.signalCode) return;
    p.kill("SIGTERM");
    await new Promise((r) => {
      const t = setTimeout(() => p.kill("SIGKILL"), 5000);
      p.once("close", () => {
        clearTimeout(t);
        r();
      });
    });
  }));
  fs.rmSync(tmp, { recursive: true, force: true });
}
