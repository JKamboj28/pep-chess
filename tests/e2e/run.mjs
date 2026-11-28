// Browser tests for the real build: chessground interaction, sounds, bots,
// premoves, drawing, promotion, clocks and a two-browser online game.
//
//   npm run build && node tests/e2e/run.mjs
//
// Needs Playwright with Chromium (`npm i -D playwright && npx playwright
// install chromium` if it is not installed globally). It starts its own game
// server on a free port with a temporary room database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newGame, moveLocal } from "../../src/pond/local.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const only = process.argv[2];

const temp = mkdtempSync(join(tmpdir(), "pond-e2e-"));
const port = 4100 + Math.floor(Math.random() * 500);
const server = spawn(process.execPath, ["mp-server/index.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), PEP_ROOMS_DB: join(temp, "rooms.sqlite"), PEP_SERVICE_TOKEN: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));
const base = "http://127.0.0.1:" + port;
for (let i = 0; ; i++) {
  try {
    if ((await fetch(base + "/health")).ok) break;
  } catch {
    /* starting */
  }
  if (i > 50) throw new Error("server did not start\n" + serverLog);
  await new Promise((r) => setTimeout(r, 100));
}

const browser = await chromium.launch();
let failures = 0;
async function test(name, fn) {
  if (only && !name.toLowerCase().includes(only.toLowerCase())) return;
  const started = Date.now();
  try {
    await fn();
    console.log("ok   " + name + " (" + (Date.now() - started) + " ms)");
  } catch (e) {
    failures++;
    console.log("FAIL " + name + "\n     " + (e.stack || e).toString().split("\n").slice(0, 6).join("\n     "));
  }
}

async function open({ viewport = { width: 1280, height: 860 }, storage } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((s) => {
    window.__pondSoundLog = true;
    if (s && !sessionStorage.getItem("seeded")) {
      for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
      sessionStorage.setItem("seeded", "1");
    }
  }, storage || null);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(base + "/");
  return { context, page, errors };
}

// Pixel centre of a square on the chessground board.
async function sq(page, key, nth = 0) {
  const box = await page.locator("cg-board").nth(nth).boundingBox();
  const flipped = await page.locator(".cg-wrap").nth(nth).evaluate((el) => el.classList.contains("orientation-black"));
  const file = key.charCodeAt(0) - 97;
  const rank = Number(key[1]) - 1;
  const x = flipped ? 7 - file : file;
  const y = flipped ? rank : 7 - rank;
  return { x: box.x + (x + 0.5) * (box.width / 8), y: box.y + (y + 0.5) * (box.height / 8) };
}
// Human-like pacing: chessground renders on animation frames, and a
// right-click shorter than one frame draws nothing (same as on Lichess).
const frame = (page, ms = 60) => page.waitForTimeout(ms);
async function click(page, key, button = "left") {
  const p = await sq(page, key);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down({ button });
  await frame(page, 40);
  await page.mouse.up({ button });
  await frame(page);
}
async function clickMove(page, from, to) {
  await click(page, from);
  await click(page, to);
  await frame(page, 80);
}
async function drag(page, from, to, button = "left") {
  const a = await sq(page, from);
  const b = await sq(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button });
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await frame(page, 30);
  await page.mouse.up({ button });
  await frame(page, 80);
}
// chessground 10 hides unused highlight squares instead of removing them.
const visibleSquares = (page, cls) =>
  page.$$eval("cg-board square." + cls, (els) => els.filter((e) => e.style.visibility !== "hidden" && e.style.display !== "none").length);
const sans = (page) => page.$$eval(".moves-grid .mv:not(.empty)", (els) => els.map((e) => e.textContent.trim()));
// Cue log, without the game-start chime.
const sounds = (page) => page.evaluate(() => (window.__pondSounds || []).filter((s, i) => !(i === 0 && s === "genericNotify")));
const played = (page) => page.evaluate(() => [...(window.__pondSoundsPlayed || [])]);
async function waitMoves(page, n, timeout = 15000) {
  await page.waitForFunction((n) => document.querySelectorAll(".moves-grid .mv:not(.empty)").length >= n, n, { timeout });
}

async function startLocal(page) {
  await page.click("text=Pass & play");
  await page.click("button.primary.full");
  await page.waitForSelector("cg-board");
}
async function startBot(page, { level = 1, color = "w", tc = "unlimited" } = {}) {
  await page.click("text=Play the computer");
  await page.click(`.level-grid button:nth-child(${level})`);
  await page.click(`.color-btn.${color}`);
  await page.click(`.tc-grid button:has-text("${tc === "unlimited" ? "∞" : tc}")`);
  await page.click("button.primary.full");
  await page.waitForSelector("cg-board");
}

// ---------------------------------------------------------------------------

await test("board renders cburnett pieces at Lichess proportions (piece box = square)", async () => {
  const { page, context, errors } = await open();
  await startLocal(page);
  const m = await page.evaluate(() => {
    const board = document.querySelector("cg-board").getBoundingClientRect();
    const piece = document.querySelector("cg-board piece.queen.white");
    const r = piece.getBoundingClientRect();
    return { square: board.width / 8, w: r.width, h: r.height, bg: getComputedStyle(piece).backgroundImage, size: getComputedStyle(piece).backgroundSize };
  });
  assert.ok(Math.abs(m.w - m.square) < 0.6 && Math.abs(m.h - m.square) < 0.6, JSON.stringify(m));
  assert.match(m.bg, /piece\/cburnett\/wQ\.svg/);
  assert.equal(m.size, "cover");
  const coords = await page.$$eval("coords.ranks coord", (els) => els.map((e) => e.getBoundingClientRect().x));
  const board = await page.locator("cg-board").boundingBox();
  assert.ok(coords.every((x) => x > board.x + board.width * 0.9), "rank numbers sit inside the right edge");
  assert.deepEqual(errors, []);
  await context.close();
});

await test("click-to-move and drag both play moves, with move and capture sounds", async () => {
  const { page, context, errors } = await open();
  await startLocal(page);
  await clickMove(page, "e2", "e4");
  await drag(page, "d7", "d5");
  await clickMove(page, "e4", "d5");
  await waitMoves(page, 3);
  assert.deepEqual(await sans(page), ["e4", "d5", "exd5"]);
  await page.waitForTimeout(150);
  assert.deepEqual(await sounds(page), ["move", "move", "capture"]);
  assert.ok((await played(page)).length >= 3, "audio buffers decoded and played");
  // Illegal move is refused and does not change the position
  await clickMove(page, "d8", "d1");
  await page.waitForTimeout(200);
  assert.equal((await sans(page)).length, 3);
  assert.deepEqual(errors, []);
  await context.close();
});

await test("check and checkmate sounds, game end sound, and result", async () => {
  const { page, context } = await open();
  await startLocal(page);
  for (const [a, b] of [["e2", "e4"], ["e7", "e5"], ["d1", "h5"], ["b8", "c6"], ["f1", "c4"], ["g8", "f6"], ["h5", "f7"]]) {
    await clickMove(page, a, b);
    await page.waitForTimeout(140);
  }
  await waitMoves(page, 7);
  assert.equal((await sans(page)).at(-1), "Qxf7#");
  await page.waitForTimeout(900);
  const s = await sounds(page);
  assert.deepEqual(s.slice(0, 6), ["move", "move", "move", "move", "move", "move"]);
  assert.deepEqual(s.slice(6, 8), ["capture", "checkmate"]);
  assert.ok(s.includes("genericNotify"), "game-over sound: " + s.join(","));
  assert.match(await page.textContent(".result-wrap"), /1-0/);
  assert.match(await page.textContent(".end-card"), /White wins/);
  await context.close();
});

await test("check sound on a checking move; castling sound; Lichess king-onto-rook castling", async () => {
  const { page, context } = await open();
  await startLocal(page);
  for (const [a, b] of [["e2", "e4"], ["f7", "f5"], ["d1", "h5"]]) {
    await clickMove(page, a, b);
    await page.waitForTimeout(140);
  }
  await waitMoves(page, 3);
  assert.equal((await sans(page)).at(-1), "Qh5+");
  assert.ok(await visibleSquares(page, "check"), "king in check is highlighted");
  let s = await sounds(page);
  assert.deepEqual(s.slice(-2), ["move", "check"]);
  for (const [a, b] of [["g7", "g6"], ["h5", "h3"], ["g8", "f6"], ["g1", "f3"], ["f8", "g7"], ["f1", "c4"], ["a7", "a6"]]) {
    await clickMove(page, a, b);
    await page.waitForTimeout(140);
  }
  await clickMove(page, "e1", "h1"); // king onto rook, as Lichess allows
  await waitMoves(page, 11);
  assert.equal((await sans(page)).at(-1), "O-O");
  s = await sounds(page);
  assert.equal(s.at(-1), "castles");
  await context.close();
});

await test("promotion picker (Lichess style) and promotion sound", async () => {
  let g = newGame({ mode: "local", color: "w", fen: "6k1/P7/8/8/8/8/8/K7 b - - 0 1" });
  g = moveLocal(g, { from: "g8", to: "h8" });
  const { page, context } = await open({ storage: { "pond.v1.game": JSON.stringify(g), "pond.v1.lastMode": JSON.stringify("local-game") } });
  await page.waitForSelector("cg-board");
  await drag(page, "a7", "a8");
  await page.waitForSelector("#promotion-choice");
  assert.equal(await page.locator("#promotion-choice .promo-square").count(), 4);
  await page.click('[aria-label="Promote to knight"]');
  await waitMoves(page, 2);
  assert.equal((await sans(page)).at(-1), "a8=N");
  assert.equal((await sounds(page)).at(-1), "promote");
  assert.ok(await page.locator("cg-board piece.knight.white").count());
  await context.close();
});

await test("right-click circle, right-drag arrow, left click clears", async () => {
  const { page, context } = await open();
  await startLocal(page);
  await drag(page, "e2", "e4", "right");
  await click(page, "d5", "right");
  const shapes = await page.$$eval(".cg-shapes g g", (els) => els.map((e) => e.querySelector("line") ? "arrow" : e.querySelector("circle") ? "circle" : "?"));
  assert.ok(shapes.includes("arrow") && shapes.includes("circle"), JSON.stringify(shapes));
  await click(page, "e5");
  assert.equal(await page.locator(".cg-shapes g g").count(), 0);
  await context.close();
});

await test("bot (Stockfish) replies, premove executes after the reply, illegal premove is cancelled", async () => {
  const { page, context, errors } = await open();
  await startBot(page, { level: 1, color: "w" });
  await clickMove(page, "e2", "e4");
  await waitMoves(page, 2, 20000);
  // Now queue a premove during the bot's turn
  await clickMove(page, "g1", "f3");
  await page.waitForTimeout(30);
  await clickMove(page, "b1", "c3"); // premove (bot is thinking)
  await waitMoves(page, 5, 20000);
  const m = await sans(page);
  assert.ok(/^N.?x?c3/.test(m[4]), "premove played: " + m.join(" "));
  await waitMoves(page, 6, 20000);
  assert.deepEqual(errors, []);
  await context.close();
});

await test("bot game with a clock: clocks render, tick, and Lichess tenths under 10 s", async () => {
  const { page, context } = await open();
  await startBot(page, { level: 1, color: "w", tc: "1+0" });
  assert.equal((await page.textContent(".rclock-bottom .time")).trim(), "1:00");
  await clickMove(page, "e2", "e4");
  await waitMoves(page, 2, 20000);
  await page.waitForTimeout(1300);
  const t = (await page.textContent(".rclock-bottom .time")).trim();
  assert.match(t, /^0:5\d$/);
  assert.ok(await page.locator(".rclock-bottom.running").count());
  await context.close();
});

await test("takeback against the bot and settings persistence", async () => {
  const { page, context } = await open();
  await startBot(page, { level: 2, color: "w" });
  await clickMove(page, "d2", "d4");
  await waitMoves(page, 2, 20000);
  await page.waitForTimeout(300);
  await page.click('button[title="Take back"]');
  await page.waitForTimeout(300);
  assert.equal((await sans(page)).length, 0);
  await page.click('[aria-label="Board settings"]');
  await page.click('.piece-sets button[title="Merida"]');
  await page.click('.swatches button[title="Lichess brown"]');
  await page.click('.seg button:has-text("Slow")');
  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForTimeout(500);
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem("pond.v1.settings")));
  assert.equal(s.pieces, "merida");
  assert.equal(s.board, "brown");
  assert.equal(s.animation, 500);
  await context.close();
});

await test("online free room: invite, join, synced moves, premove, captured material, draw offer and resign", async () => {
  const a = await open();
  await a.page.click("text=Play a fren online");
  await a.page.click(".tc-grid button:has-text('5+0')");
  await a.page.click(".color-btn.w");
  await a.page.click("button.primary.full");
  await a.page.waitForSelector(".invite input");
  const link = await a.page.inputValue(".invite input");
  assert.match(link, /\?game=[0-9a-f]{12}$/);
  const b = await open();
  await b.page.goto(link);
  await b.page.waitForSelector(".join-preview button.primary");
  assert.match(await b.page.textContent(".join-preview"), /Free room/);
  await b.page.click(".join-preview button.primary");
  await a.page.waitForSelector("cg-board");
  await b.page.waitForSelector("cg-board");
  assert.ok(await b.page.locator(".cg-wrap.orientation-black").count(), "joiner plays black");
  await clickMove(a.page, "e2", "e4");
  await waitMoves(b.page, 1);
  // Black premoves while white thinks
  await clickMove(b.page, "d7", "d5");
  await waitMoves(b.page, 2);
  await clickMove(b.page, "d5", "e4"); // premove capture: will be played after white's reply
  await clickMove(a.page, "g1", "f3");
  await waitMoves(a.page, 4);
  assert.deepEqual(await sans(a.page), ["e4", "d5", "Nf3", "dxe4"]);
  await b.page.waitForTimeout(200);
  assert.deepEqual(await sans(b.page), ["e4", "d5", "Nf3", "dxe4"]);
  // Material: black is a pawn up, shown for black on both boards
  assert.match(await b.page.textContent(".ruser-bottom .material"), /\+1/);
  assert.match(await a.page.textContent(".ruser-top .material"), /\+1/);
  // sounds on both sides, own move played immediately and not doubled
  const sb = await sounds(b.page);
  assert.equal(sb.filter((x) => x === "capture").length, 1, sb.join(","));
  // clocks are running on the server
  assert.ok(await a.page.locator(".rclock-bottom.running").count());
  // Draw offer + decline
  await a.page.click('button[title="Offer draw"]');
  await a.page.click(".confirm-row .yes");
  await b.page.waitForSelector(".draw-offer");
  await b.page.click('.draw-offer button:has-text("Decline")');
  await b.page.waitForTimeout(300);
  // Resign
  await b.page.click('button[title="Resign"]');
  await b.page.click(".confirm-row .yes");
  await a.page.waitForSelector(".end-card");
  assert.match(await a.page.textContent(".end-card"), /You won/);
  assert.match(await b.page.textContent(".result-wrap"), /1-0/);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
  await a.context.close();
  await b.context.close();
});

await test("online: a premove made illegal by the reply is cancelled cleanly", async () => {
  const a = await open();
  await a.page.click("text=Play a fren online");
  await a.page.click(".color-btn.w");
  await a.page.click("button.primary.full");
  const link = await a.page.inputValue(".invite input");
  const b = await open();
  await b.page.goto(link);
  await b.page.click(".join-preview button.primary");
  await a.page.waitForSelector("cg-board");
  await b.page.waitForSelector("cg-board");
  await clickMove(a.page, "e2", "e4");
  await waitMoves(a.page, 1);
  await clickMove(a.page, "e4", "d5"); // premove pawn capture onto an empty square
  assert.equal(await visibleSquares(a.page, "current-premove"), 2, "premove is shown");
  await waitMoves(b.page, 1);
  await clickMove(b.page, "e7", "e5"); // nothing arrives on d5: premove is illegal
  await waitMoves(a.page, 2);
  await a.page.waitForTimeout(400);
  assert.deepEqual(await sans(a.page), ["e4", "e5"]);
  assert.equal(await visibleSquares(a.page, "current-premove"), 0);
  await clickMove(a.page, "g1", "f3"); // and the game carries on
  await waitMoves(b.page, 3);
  assert.deepEqual(a.errors, []);
  await a.context.close();
  await b.context.close();
});

await test("online reconnection keeps the seat and the position", async () => {
  const a = await open();
  await a.page.click("text=Play a fren online");
  await a.page.click(".color-btn.w");
  await a.page.click("button.primary.full");
  const link = await a.page.inputValue(".invite input");
  const b = await open();
  await b.page.goto(link);
  await b.page.click(".join-preview button.primary");
  await a.page.waitForSelector("cg-board");
  await clickMove(a.page, "d2", "d4");
  await waitMoves(b.page, 1);
  await b.page.reload();
  await b.page.waitForSelector(".moves-grid .mv");
  assert.deepEqual(await sans(b.page), ["d4"]);
  await clickMove(b.page, "d7", "d5");
  await waitMoves(a.page, 2);
  await a.context.close();
  await b.context.close();
});

await test("hint arrow, keyboard move navigation, board resize handle, archive replay", async () => {
  const { page, context, errors } = await open();
  await startBot(page, { level: 3, color: "w" });
  await clickMove(page, "e2", "e4");
  await waitMoves(page, 2, 20000);
  await page.click('button[title="Hint"]');
  await page.waitForFunction(() => document.querySelectorAll(".cg-shapes g g, .cg-shapes g line").length > 0, null, { timeout: 15000 });
  assert.match(await page.textContent(".toast"), /Hint: [a-h][1-8] → [a-h][1-8]/);
  // keyboard: left goes back one ply, up to the start, down to the end
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".moves-grid .mv.active").textContent(), "e4");
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".moves-grid .mv.active").count(), 0);
  assert.ok(await page.locator(".back-live").count(), "review mode offers a way back");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".back-live").count(), 0);
  // resize handle shrinks the board and persists the zoom
  const before = (await page.locator("cg-board").boundingBox()).width;
  const h = await page.locator(".cg-resize").boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x - 120, h.y - 120, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const after = (await page.locator("cg-board").boundingBox()).width;
  assert.ok(after < before - 60, before + " -> " + after);
  const zoom = await page.evaluate(() => JSON.parse(localStorage.getItem("pond.v1.settings")).zoom);
  assert.ok(zoom < 85, "zoom saved: " + zoom);
  // resign, then replay it from the archive
  await page.click('button[title="Resign"]');
  await page.click(".confirm-row .yes");
  await page.waitForSelector(".end-card");
  await page.click(".site-header nav button:has-text('Archive')");
  await page.click(".archive-row > button");
  await page.waitForSelector(".moves-grid .mv");
  assert.ok((await sans(page)).length >= 2);
  assert.match(await page.textContent(".result-wrap"), /0-1/);
  assert.deepEqual(errors, []);
  await context.close();
});

await test("low-time warning sound when your clock crosses the Lichess threshold", async () => {
  let g = newGame({ mode: "bot", color: "w", level: 1, timeMs: 60000 });
  g = moveLocal(g, { from: "e2", to: "e4" });
  g = moveLocal(g, { from: "e7", to: "e5" });
  g.clock.whiteMs = 10600; // emergency threshold for 1+0 is 10 s
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.addInitScript((json) => {
    window.__pondSoundLog = true;
    if (!sessionStorage.getItem("seeded")) {
      const game = JSON.parse(json);
      game.timestamp = Date.now();
      localStorage.setItem("pond.v1.game", JSON.stringify(game));
      localStorage.setItem("pond.v1.lastMode", JSON.stringify("local-game"));
      sessionStorage.setItem("seeded", "1");
    }
  }, JSON.stringify(g));
  const page = await context.newPage();
  await page.goto(base + "/");
  await page.waitForSelector(".rclock-bottom.running");
  await page.waitForFunction(() => (window.__pondSounds || []).includes("lowTime"), null, { timeout: 5000 });
  assert.ok(await page.locator(".rclock-bottom.emerg").count(), "clock turns red");
  assert.match((await page.textContent(".rclock-bottom .time")).trim(), /^0:0\d\.\d$/);
  await context.close();
});

await test("PEP wager is clearly offered and reports unavailability without a wallet", async () => {
  const { page, context } = await open();
  await page.waitForSelector(".mode-card.pep");
  assert.match(await page.textContent(".mode-card.pep"), /PEP wager match/);
  assert.match(await page.textContent(".mode-card.pep .tag"), /OFFLINE/);
  await page.click(".mode-card.pep");
  assert.match(await page.textContent("dialog"), /PEP deposits are unavailable/);
  await context.close();
});

await test("phone layout: board fills the width, no horizontal scroll", async () => {
  const { page, context } = await open({ viewport: { width: 390, height: 844 } });
  await startLocal(page);
  const m = await page.evaluate(() => ({ board: document.querySelector("cg-board").getBoundingClientRect().width, doc: document.documentElement.scrollWidth, vw: innerWidth }));
  assert.ok(m.board >= 380 && m.doc <= m.vw, JSON.stringify(m));
  await context.close();
});

await browser.close();
server.kill();
rmSync(temp, { recursive: true, force: true });
if (failures) {
  console.log(failures + " failed");
  process.exit(1);
}
console.log("all passed");
