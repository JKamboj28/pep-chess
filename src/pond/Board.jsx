// The Lichess board (chessground) wrapped for React. Chessground owns the
// interaction details exactly as on lichess.org: drag and click-to-move,
// premoves, right-click circles/arrows (shift/ctrl = red, alt = blue,
// shift+alt = yellow), legal-move dots, last-move and check highlights,
// and piece animation.
import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, forwardRef } from "react";
import { Chessground } from "@lichess-org/chessground";
import { Chess } from "chess.js";
import { destsFor, normaliseCastle } from "./chess-utils.js";

const ROLE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const COLOR = { w: "white", b: "black" };

const Board = forwardRef(function Board(
  {
    fen,
    orientation = "white",
    lastMove,
    playerColor, // "white" | "black" | "both" | undefined (view only)
    canMove,
    premove = true,
    showDests = true,
    animation = 250,
    coordinates = true,
    autoQueen = "premove", // never | premove | always
    hint,
    onMove,
    onPremove,
  },
  ref,
) {
  const el = useRef(null);
  const cg = useRef(null);
  const [promotion, setPromotion] = useState(null);
  const latest = useRef({});
  useLayoutEffect(() => {
    latest.current = { fen, onMove, onPremove, autoQueen, canMove };
  });

  function finishMove(from, to, meta) {
    const { fen: position, onMove: send, autoQueen: aq } = latest.current;
    const move = normaliseCastle(position, from, to);
    const c = new Chess(position);
    const piece = c.get(move.from);
    const promoting = piece?.type === "p" && (move.to[1] === "8" || move.to[1] === "1");
    if (promoting) {
      if (aq === "always" || (aq === "premove" && meta?.premove)) {
        send?.({ ...move, promotion: "q" });
        return;
      }
      setPromotion({ ...move, color: piece.color, fen: position });
      return;
    }
    send?.(move);
  }

  useLayoutEffect(() => {
    cg.current = Chessground(el.current, {
      fen,
      orientation,
      disableContextMenu: true,
      coordinates,
      addDimensionsCssVarsTo: el.current.parentElement,
      animation: { enabled: animation > 0, duration: animation },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        showDests,
        rookCastle: true,
        events: { after: (o, d, meta) => finishMove(o, d, meta) },
      },
      premovable: {
        enabled: premove,
        showDests,
        castle: true,
        events: {
          set: (o, d) => latest.current.onPremove?.({ from: o, to: d }),
          unset: () => latest.current.onPremove?.(null),
        },
      },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      drawable: { enabled: true, defaultSnapToValidMove: true },
    });
    return () => {
      cg.current?.destroy();
      cg.current = null;
    };
    // The instance is created once; later props are applied below.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const previousFen = useRef(fen);
  useEffect(() => {
    const api = cg.current;
    if (!api) return;
    const c = new Chess(fen);
    const turn = COLOR[c.turn()];
    const positionChanged = previousFen.current !== fen;
    previousFen.current = fen;
    api.set({
      fen,
      orientation,
      turnColor: turn,
      lastMove: lastMove ? [lastMove.from, lastMove.to] : undefined,
      check: c.isCheck() ? turn : false,
      coordinates,
      animation: { enabled: animation > 0, duration: animation },
      movable: {
        // Like Lichess: the player's colour stays movable during the
        // opponent's turn (no dests), which is what enables premoves.
        color: playerColor === "both" ? (canMove ? turn : undefined) : playerColor,
        dests: canMove ? destsFor(fen) : new Map(),
        showDests,
      },
      premovable: { enabled: premove && playerColor !== "both", showDests },
    });
    // After the opponent's reply, play a queued premove (Lichess behaviour).
    if (positionChanged && canMove && playerColor !== "both" && api.state.premovable.current) {
      setTimeout(() => cg.current?.playPremove(), 0);
    }
  }, [fen, orientation, lastMove?.from, lastMove?.to, playerColor, canMove, premove, showDests, animation, coordinates]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    cg.current?.setAutoShapes(hint ? [{ orig: hint.from, dest: hint.to, brush: "paleBlue" }] : []);
  }, [hint?.from, hint?.to]); // eslint-disable-line react-hooks/exhaustive-deps


  useImperativeHandle(ref, () => ({
    cancelPremove: () => cg.current?.cancelPremove(),
    clearShapes: () => cg.current?.setShapes([]),
    api: () => cg.current,
  }));

  function choose(role) {
    const p = promotion;
    setPromotion(null);
    if (role) latest.current.onMove?.({ from: p.from, to: p.to, promotion: role });
    else cg.current?.set({ fen: latest.current.fen }); // cancelled: undo the drop
  }

  return (
    <div className="cg-wrap-outer">
      <div ref={el} className="cg-wrap" />
      {/* A pending promotion is dropped if the position moves on. */}
      {promotion && promotion.fen === fen && (
        <PromotionChoice
          square={promotion.to}
          color={promotion.color}
          orientation={orientation}
          onChoose={choose}
        />
      )}
    </div>
  );
});

// Lichess's promotion picker: a column on the promotion file, queen on the
// promotion square, then knight, rook, bishop.
function PromotionChoice({ square, color, orientation, onChoose }) {
  const file = square.charCodeAt(0) - 97;
  const left = (orientation === "white" ? file : 7 - file) * 12.5;
  const top = (color === "w") === (orientation === "white");
  const roles = ["q", "n", "r", "b"];
  return (
    <div id="promotion-choice" className={top ? "top" : "bottom"} onClick={() => onChoose(null)}>
      {roles.map((r, i) => (
        <button
          type="button"
          key={r}
          className="promo-square"
          style={{ left: left + "%", top: (top ? i : 7 - i) * 12.5 + "%" }}
          onClick={(e) => {
            e.stopPropagation();
            onChoose(r);
          }}
          aria-label={"Promote to " + ROLE[r]}
        >
          <span className={"pc " + ROLE[r] + " " + COLOR[color]} />
        </button>
      ))}
    </div>
  );
}

export default Board;
