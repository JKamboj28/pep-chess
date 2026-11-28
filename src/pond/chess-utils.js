import { Chess } from "chess.js";

// Legal destinations for chessground, including Lichess's "king onto rook"
// castling squares.
export function destsFor(fen) {
  const c = new Chess(fen);
  const dests = new Map();
  for (const m of c.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
    if (m.flags.includes("k") || m.flags.includes("q")) {
      const rook = (m.flags.includes("k") ? "h" : "a") + m.from[1];
      dests.get(m.from).push(rook);
    }
  }
  return dests;
}

// Map a king-onto-rook drop back to the chess.js castling move.
export function normaliseCastle(fen, from, to) {
  const c = new Chess(fen);
  const piece = c.get(from);
  const target = c.get(to);
  if (piece?.type === "k" && target?.type === "r" && target.color === piece.color) {
    return { from, to: (to[0] === "h" ? "g" : "c") + from[1] };
  }
  return { from, to };
}

