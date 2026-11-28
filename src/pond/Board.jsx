import React, { useState, useMemo } from "react";
import { Chess } from "chess.js";
import { Modal } from "./ui.jsx";
import { asset } from "./util.js";
const names = {
  p: "pawn",
  r: "rook",
  n: "knight",
  b: "bishop",
  q: "queen",
  k: "king",
};
export function Piece({ color, type }) {
  return (
    <img
      draggable="false"
      alt=""
      src={asset("/pieces/cburnett/" + color + type.toUpperCase() + ".svg")}
    />
  );
}
export default function Board({
  fen,
  orientation,
  canMove,
  last,
  hint,
  onMove,
  showTargets,
}) {
  const game = useMemo(() => new Chess(fen), [fen]);
  const [selected, setSelect] = useState(null),
    [promote, setPromotion] = useState(null);
  const files = orientation === "w" ? "abcdefgh" : "hgfedcba",
    ranks = orientation === "w" ? "87654321" : "12345678";
  const targets = selected
    ? game.moves({ square: selected, verbose: true }).map((m) => m.to)
    : [];
  function move(from, to) {
    if (!canMove || !from) return;
    const legal = game
      .moves({ square: from, verbose: true })
      .filter((m) => m.to === to);
    if (!legal.length) return;
    if (legal.some((m) => m.promotion)) {
      setPromotion({ from, to });
      return;
    }
    setSelect(null);
    onMove({ from, to });
  }
  function click(sq) {
    if (!canMove) return;
    if (selected && targets.includes(sq)) move(selected, sq);
    else
      setSelect(
        selected !== sq && game.get(sq)?.color === game.turn() ? sq : null,
      );
  }
  return (
    <div className="board-frame">
      <div className="board" role="group" aria-label="Chessboard">
        {[...ranks].flatMap((r, y) =>
          [...files].map((f, x) => {
            const sq = f + r,
              p = game.get(sq),
              dark = (f.charCodeAt(0) - 97 + Number(r)) % 2 === 1;
            return (
              <button
                key={sq}
                type="button"
                data-square={sq}
                aria-label={
                  sq +
                  (p
                    ? " " +
                      (p.color === "w" ? "white " : "black ") +
                      names[p.type]
                    : " empty")
                }
                className={
                  "square " +
                  (dark ? "dark" : "light") +
                  (last && (last.from === sq || last.to === sq)
                    ? " last"
                    : "") +
                  (selected === sq ? " selected" : "") +
                  (hint && [hint.from, hint.to].includes(sq) ? " hint" : "") +
                  (p?.type === "k" && p.color === game.turn() && game.isCheck()
                    ? " check"
                    : "")
                }
                draggable={canMove && p?.color === game.turn()}
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", sq);
                  setSelect(sq);
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const source = e.dataTransfer.getData("text/plain");
                  if (/^[a-h][1-8]$/.test(source)) move(source, sq);
                }}
                onClick={() => click(sq)}
                onKeyDown={(e) => {
                  const d = {
                    ArrowUp: [0, -1],
                    ArrowDown: [0, 1],
                    ArrowLeft: [-1, 0],
                    ArrowRight: [1, 0],
                  }[e.key];
                  if (d) {
                    e.preventDefault();
                    const other =
                      files[x + d[0]] && ranks[y + d[1]]
                        ? files[x + d[0]] + ranks[y + d[1]]
                        : null;
                    if (other)
                      e.currentTarget.parentNode
                        .querySelector('[data-square="' + other + '"]')
                        .focus();
                  }
                }}
              >
                {x === 0 && <span className="rank">{r}</span>}
                {y === 7 && <span className="file">{f}</span>}
                {p && <Piece type={p.type} color={p.color} />}{" "}
                {showTargets && targets.includes(sq) && (
                  <i className={p ? "target take" : "target"} />
                )}
              </button>
            );
          }),
        )}
      </div>
      {promote && (
        <Modal title="Promote your pawn" close={() => setPromotion(null)}>
          <div className="promotions">
            {["q", "r", "b", "n"].map((t) => (
              <button
                key={t}
                aria-label={"Promote to " + names[t]}
                onClick={() => {
                  onMove({ ...promote, promotion: t });
                  setPromotion(null);
                  setSelect(null);
                }}
              >
                <Piece color={game.turn()} type={t} />
                {names[t]}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
