// Sanity check that the bot levels are ordered by strength: plays level pairs
// against each other with the same settings the browser uses.
//   node scripts/bot-ladder.mjs 1:3 3:5 5:7  [games per pair, default 6]
import { createRequire } from "node:module";
import { Chess } from "chess.js";
import { LEVELS, pickBest } from "../src/pond/engine.js";
const require = createRequire(import.meta.url);
const load = require("stockfish");

function engine() {
  return new Promise((resolve) => {
    const listeners = new Set();
    const sf = load("lite-single", (line) => listeners.forEach((fn) => fn(line)));
    const send = (c) => sf.processCommand(c);
    const until = (token, onLine) => new Promise((ok) => {
      const fn = (l) => { onLine?.(l); if (l.startsWith(token)) { listeners.delete(fn); ok(l); } };
      listeners.add(fn);
    });
    send("uci");
    until("uciok").then(() => resolve({ send, until, quit: () => sf.terminate?.() }));
  });
}

async function move(e, moves, level) {
  const cfg = LEVELS[level - 1];
  const negative = cfg.skill < 0;
  e.send("setoption name Skill Level value " + (negative ? 20 : cfg.skill));
  e.send("setoption name MultiPV value " + (negative ? 4 : 1));
  e.send("position startpos" + (moves.length ? " moves " + moves.join(" ") : ""));
  const lines = new Map();
  const done = e.until("bestmove", (l) => {
    const d = / depth (\d+)/.exec(l), pv = / pv (\S+)/.exec(l), sc = / score (cp|mate) (-?\d+)/.exec(l);
    if (!d || !pv || !sc || / (upper|lower)bound/.test(l)) return;
    const k = Number(/ multipv (\d+)/.exec(l)?.[1] || 1);
    const value = sc[1] === "cp" ? Number(sc[2]) * 2.08 : (Number(sc[2]) > 0 ? 1 : -1) * (32000 - Math.abs(Number(sc[2])) * 2);
    lines.set(k, { move: pv[1], value });
  });
  e.send("go depth " + cfg.depth + " movetime " + cfg.movetime);
  const best = (await done).split(" ")[1];
  return negative && lines.size > 1 ? pickBest([...lines.values()], cfg.skill) : best;
}

async function game(white, black, e) {
  const c = new Chess();
  const moves = [];
  e.send("ucinewgame");
  while (!c.isGameOver() && moves.length < 240) {
    const uci = await move(e, moves, c.turn() === "w" ? white : black);
    c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    moves.push(uci);
  }
  if (c.isCheckmate()) return c.turn() === "w" ? 0 : 1;
  return 0.5;
}

const pairs = process.argv.slice(2).filter((a) => a.includes(":")).map((a) => a.split(":").map(Number));
const per = Number(process.argv.find((a) => /^\d+$/.test(a)) || 6);
const e = await engine();
for (const [lo, hi] of pairs.length ? pairs : [[1, 3], [3, 5], [5, 7]]) {
  let hiScore = 0;
  for (let i = 0; i < per; i++) {
    const hiWhite = i % 2 === 0;
    const r = await game(hiWhite ? hi : lo, hiWhite ? lo : hi, e);
    hiScore += hiWhite ? r : 1 - r;
  }
  console.log(`level ${hi} vs level ${lo}: ${hiScore}/${per} for level ${hi}`);
}
e.quit();
process.exit(0);
