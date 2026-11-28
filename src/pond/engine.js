// Stockfish in a Web Worker. The eight levels use the same engine settings as
// Lichess's "Play with the computer" levels (lichess-org/fishnet, api.rs):
// Skill Level, a depth limit and a move time. Lichess runs Fairy-Stockfish
// with a classical evaluation and allows negative skill levels; standard
// Stockfish stops at Skill Level 0, so levels 1-3 reproduce Fairy-Stockfish's
// skill pick (Skill::pick_best) over the top four lines here. The strength is
// therefore close to, but not certified as, the matching Lichess level.
import { Chess } from "chess.js";
import { asset } from "./util.js";

export const LEVELS = [
  { level: 1, skill: -9, depth: 5, movetime: 50, name: "Tadpole", portrait: "/pond/bot-easy.webp", blurb: "Just hatched. Hangs pieces and misses mates." },
  { level: 2, skill: -5, depth: 5, movetime: 100, name: "Froglet", portrait: "/pond/bot-easy.webp", blurb: "Knows how the pieces move, not always why." },
  { level: 3, skill: -1, depth: 5, movetime: 150, name: "Pond Skater", portrait: "/pond/bot-easy.webp", blurb: "Spots simple captures. Leaves its own pieces loose." },
  { level: 4, skill: 3, depth: 5, movetime: 200, name: "Club Pepe", portrait: "/pond/bot-medium.webp", blurb: "A friendly club player with a soft spot for forks." },
  { level: 5, skill: 7, depth: 5, movetime: 300, name: "Bullfrog", portrait: "/pond/bot-medium.webp", blurb: "Solid and tactical. Punishes loose pieces." },
  { level: 6, skill: 11, depth: 8, movetime: 400, name: "Swamp Sage", portrait: "/pond/bot-medium.webp", blurb: "Plans ahead and rarely blunders." },
  { level: 7, skill: 16, depth: 13, movetime: 500, name: "The Pondmaster", portrait: "/pond/bot-hard.webp", blurb: "A strong engine. Expect to be outplayed." },
  { level: 8, skill: 20, depth: 22, movetime: 1000, name: "Frog King", portrait: "/pond/bot-hard.webp", blurb: "Full-strength Stockfish. Good luck." },
];

export function levelInfo(level) {
  return LEVELS.find((l) => l.level === Number(level)) || LEVELS[3];
}

// Older saves used three named strengths.
export function normalizeLevel(level) {
  const legacy = { easy: 2, medium: 4, hard: 7 };
  const n = legacy[level] ?? Number(level);
  return Number.isInteger(n) && n >= 1 && n <= 8 ? n : 4;
}

const ENGINE_URL = "/engine/stockfish-19-lite-single.js";
// Fairy-Stockfish internal units: PawnValueEg = 208, PawnValueMg = 126.
const INTERNAL_PER_CP = 2.08;
const PAWN_MG = 126;

export function uciOf(move) {
  return move.from + move.to + (move.promotion || "");
}

function parseInfo(line) {
  const depth = / depth (\d+)/.exec(line);
  const pv = / pv ([a-h][1-8][a-h][1-8][qrbn]?)/.exec(line);
  const score = / score (cp|mate) (-?\d+)/.exec(line);
  if (!depth || !pv || !score || / (upper|lower)bound/.test(line)) return null;
  const multipv = Number(/ multipv (\d+)/.exec(line)?.[1] || 1);
  const value =
    score[1] === "cp"
      ? Number(score[2]) * INTERNAL_PER_CP
      : (Number(score[2]) > 0 ? 1 : -1) * (32000 - Math.abs(Number(score[2])) * 2);
  return { depth: Number(depth[1]), multipv, move: pv[1], value, cp: score[1] === "cp" ? Number(score[2]) : null, mate: score[1] === "mate" ? Number(score[2]) : null };
}

// Fairy-Stockfish Skill::pick_best, for negative skill levels.
export function pickBest(lines, level, random = Math.random) {
  const sorted = [...lines].sort((a, b) => b.value - a.value);
  if (!sorted.length) return null;
  const top = sorted[0].value;
  const delta = Math.min(top - sorted[sorted.length - 1].value, PAWN_MG);
  const weakness = 120 - 2 * level;
  let best = sorted[0].move;
  let maxScore = -Infinity;
  for (const l of sorted) {
    const push = (weakness * (top - l.value) + delta * Math.floor(random() * weakness)) / 128;
    if (l.value + push >= maxScore) {
      maxScore = l.value + push;
      best = l.move;
    }
  }
  return best;
}

class Engine {
  constructor() {
    this.worker = null;
    this.failed = false;
    this.queue = Promise.resolve();
    this.listeners = new Set();
    this.ready = null;
  }

  start() {
    if (this.worker || this.failed) return this.ready;
    try {
      this.worker = new Worker(asset(ENGINE_URL));
    } catch {
      this.failed = true;
      return Promise.reject(new Error("Engine unavailable"));
    }
    this.worker.onmessage = (e) => {
      const line = typeof e.data === "string" ? e.data : "";
      for (const fn of [...this.listeners]) fn(line);
    };
    this.worker.onerror = () => {
      this.failed = true;
      for (const fn of [...this.listeners]) fn("__error__");
    };
    this.ready = this.until("uciok", ["uci"]).then(() => this.until("readyok", ["isready"]));
    return this.ready;
  }

  send(cmd) {
    this.worker?.postMessage(cmd);
  }

  until(token, commands, onLine) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(fn);
        reject(new Error("Engine timeout"));
      }, 20000);
      const fn = (line) => {
        if (line === "__error__") {
          clearTimeout(timer);
          this.listeners.delete(fn);
          reject(new Error("Engine failed"));
          return;
        }
        onLine?.(line);
        if (line.startsWith(token)) {
          clearTimeout(timer);
          this.listeners.delete(fn);
          resolve(line);
        }
      };
      this.listeners.add(fn);
      for (const c of commands) this.send(c);
    });
  }

  // Serialise searches: a new request stops the running one first.
  search({ initialFen, moves, level, clockLimitMs, hint = false, signal }) {
    const job = this.queue.then(async () => {
      if (signal?.aborted) return null;
      await this.start();
      const cfg = hint ? { skill: 20, depth: 16, movetime: 900 } : levelInfo(level);
      // Lichess plays at least level 3 in games under a minute.
      const effective =
        !hint && clockLimitMs && clockLimitMs < 60000 && cfg.level < 3 ? levelInfo(3) : cfg;
      const negative = effective.skill < 0;
      const multipv = negative ? 4 : 1;
      this.send("setoption name Skill Level value " + (negative ? 20 : effective.skill));
      this.send("setoption name MultiPV value " + multipv);
      this.send("position fen " + initialFen + (moves.length ? " moves " + moves.join(" ") : ""));
      const lines = new Map();
      const abort = () => this.send("stop");
      signal?.addEventListener("abort", abort, { once: true });
      let best;
      try {
        best = await this.until("bestmove", ["go depth " + effective.depth + " movetime " + effective.movetime], (line) => {
          const info = parseInfo(line);
          if (!info) return;
          const prev = lines.get(info.multipv);
          if (!prev || info.depth >= prev.depth) lines.set(info.multipv, info);
        });
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      if (signal?.aborted) return null;
      const engineMove = best.split(" ")[1];
      if (!engineMove || engineMove === "(none)") return null;
      let chosen = engineMove;
      if (negative && lines.size > 1) {
        // Use the deepest depth reported for every line.
        const all = [...lines.values()];
        chosen = pickBest(all, effective.skill) || engineMove;
      }
      const top = lines.get(1);
      return { uci: chosen, cp: top?.cp ?? null, mate: top?.mate ?? null };
    });
    this.queue = job.catch(() => {});
    return job;
  }

  newGame() {
    if (this.worker) this.send("ucinewgame");
  }
}

let shared = null;
export function engine() {
  if (!shared) shared = new Engine();
  return shared;
}

// Converts the engine's UCI move to a chess.js move object for a position.
export function uciToMove(fen, uci) {
  if (!uci) return null;
  const c = new Chess(fen);
  try {
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { from: m.from, to: m.to, ...(m.promotion ? { promotion: m.promotion } : {}) };
  } catch {
    return null;
  }
}
