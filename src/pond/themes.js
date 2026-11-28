// Board colours and piece sets. Boards are flat two-colour SVGs, like
// Lichess's solid boards; coordinates take the opposite square's colour.
export const BOARDS = {
  pond: ["Lily pad", "#e3e9c5", "#73996a"],
  green: ["Lichess green", "#ffffdd", "#86a666"],
  brown: ["Lichess brown", "#f0d9b5", "#b58863"],
  blue: ["Lichess blue", "#dee3e6", "#8ca2ad"],
  wood: ["Walnut", "#efdcbc", "#a77953"],
  slate: ["Moonlight", "#dce5e7", "#748499"],
  lagoon: ["Lagoon", "#d6ebdf", "#51928a"],
  violet: ["Wisteria", "#e7e1ef", "#9682ac"],
  blush: ["Lotus", "#f4e2d8", "#bf8f91"],
  glacier: ["Glacier", "#e2edf3", "#749db5"],
  ember: ["Ember", "#eadabf", "#ae7055"],
  ic: ["Swamp mist", "#ececec", "#c1c18e"],
};

export const PIECE_SETS = {
  cburnett: "Cburnett",
  merida: "Merida",
  chessnut: "Chessnut",
  fantasy: "Fantasy",
  spatial: "Spatial",
  celtic: "Celtic",
  pirouetti: "Pirouetti",
  mpchess: "MPChess",
  pixel: "Pixel",
  rhosgfx: "RhosGFX",
};

const ROLES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export function boardSvg(light, dark) {
  let rects = "";
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      if ((x + y) % 2) rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges"><rect width="8" height="8" fill="${light}"/><g fill="${dark}">${rects}</g></svg>`;
  return "url(\"data:image/svg+xml," + encodeURIComponent(svg) + "\")";
}

export function themeCss(boardKey, pieceKey, assetFn = (p) => p) {
  const [, light, dark] = BOARDS[boardKey] || BOARDS.pond;
  const set = PIECE_SETS[pieceKey] ? pieceKey : "cburnett";
  let css =
    `.pond-board cg-board{background-color:${light};background-image:${boardSvg(light, dark)}}` +
    `.pond-board{---cg-ccw:${light};---cg-ccb:${dark}}`;
  for (const [c, color] of [["w", "white"], ["b", "black"]])
    for (const [r, role] of Object.entries(ROLES)) {
      const url = assetFn(`/piece/${set}/${c}${r.toUpperCase()}.svg`);
      css += `.cg-wrap piece.${role}.${color},.pc.${role}.${color}{background-image:url("${url}")}`;
    }
  return css;
}
