export const palettes = {
  pond: ["Lily pad", "#e1e6c8", "#679373"],
  wood: ["Walnut", "#efdcbc", "#a77953"],
  slate: ["Moonlight", "#dce5e7", "#748499"],
  classic: ["Tournament", "#f0d9b5", "#b58863"],
  lagoon: ["Lagoon", "#d6ebdf", "#51928a"],
  violet: ["Wisteria", "#e7e1ef", "#9682ac"],
  blush: ["Lotus", "#f4e2d8", "#bf8f91"],
  glacier: ["Glacier", "#e2edf3", "#749db5"],
  ember: ["Ember", "#eadabf", "#ae7055"],
};
export const opponents = {
  easy: {
    name: "Tadpole",
    tag: "Chill",
    detail: "Plays quick, short combinations.",
    portrait: "/pond/bot-easy.webp",
  },
  medium: {
    name: "Club Pepe",
    tag: "Club",
    detail: "Looks for forks and hanging pieces.",
    portrait: "/pond/bot-medium.webp",
  },
  hard: {
    name: "The Pondmaster",
    tag: "Expert",
    detail: "Looks further ahead in tactical positions.",
    portrait: "/pond/bot-hard.webp",
  },
};
export const inks = {
  green: "#27884e",
  red: "#cf4544",
  blue: "#286caf",
  gold: "#d69b22",
};
export function coords(sq, side = "w") {
  const x = sq.charCodeAt(0) - 97,
    y = 8 - Number(sq[1]);
  return side === "w" ? [x, y] : [7 - x, 7 - y];
}
export function squareAt(x, y, side) {
  if (x < 0 || y < 0 || x >= 8 || y >= 8) return null;
  return (
    String.fromCharCode(97 + (side === "w" ? x : 7 - x)) +
    (side === "w" ? 8 - y : y + 1)
  );
}
// A premove describes the geometry only. The opponent's reply can open a file,
// move a piece onto a pawn's capture square, or make the move illegal.
export function premoveSquares(game, from, color) {
  const p = game.get(from);
  if (!p || p.color !== color) return [];
  const [fx, fy] = coords(from),
    direction = color === "w" ? -1 : 1;
  const rights = game.fen().split(" ")[2];
  const out = [];
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const to = squareAt(x, y, "w");
      const dx = Math.abs(x - fx),
        dy = Math.abs(y - fy);
      if (!dx && !dy) continue;
      let castle = false;
      if (
        p.type === "k" &&
        fx === 4 &&
        fy === (color === "w" ? 7 : 0) &&
        y === fy &&
        (x === 2 || x === 6)
      ) {
        const flag = x === 6 ? "K" : "Q";
        castle = rights.includes(color === "w" ? flag : flag.toLowerCase());
      }
      const ok = {
        p:
          (y - fy === direction && dx <= 1) ||
          (dx === 0 &&
            y - fy === 2 * direction &&
            fy === (color === "w" ? 6 : 1)),
        n: dx * dy === 2,
        b: dx === dy,
        r: !dx || !dy,
        q: dx === dy || !dx || !dy,
        k: (dx <= 1 && dy <= 1) || castle,
      }[p.type];
      if (ok) out.push(to);
    }
  return out;
}
export function checkQueued(game, queued, ply, player) {
  if (!queued || game.turn() !== player || ply !== queued.ply + 1) return false;
  return game
    .moves({ square: queued.from, verbose: true })
    .some((m) => m.to === queued.to && m.promotion === queued.promotion);
}
export function toggleMark(previous, shape) {
  const matches = (s) => s.from === shape.from && s.to === shape.to;
  const existing = previous.find(matches),
    others = previous.filter((s) => !matches(s));
  return existing?.ink === shape.ink ? others : [...others, shape];
}
export function slidePairs(previous, current, last, orientation) {
  if (
    !previous ||
    previous.fen === current.fen() ||
    !last ||
    previous.orientation !== orientation
  )
    return [];
  const moved = current.get(last.to),
    source = previous.game.get(last.from);
  if (
    !moved ||
    source?.color !== moved.color ||
    current.get(last.from) ||
    previous.game.turn() === current.turn()
  )
    return [];
  const pairs = [[last.from, last.to]];
  if (
    source.type === "k" &&
    Math.abs(last.from.charCodeAt(0) - last.to.charCodeAt(0)) === 2
  ) {
    const rank = last.from[1],
      short = last.to[0] === "g";
    pairs.push([(short ? "h" : "a") + rank, (short ? "f" : "d") + rank]);
  }
  return pairs;
}
