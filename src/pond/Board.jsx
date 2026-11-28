import React, {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
} from "react";
import { Chess } from "chess.js";
import { Modal } from "./ui.jsx";
import { asset } from "./util.js";
import {
  coords,
  squareAt,
  premoveSquares,
  checkQueued,
  toggleMark,
  slidePairs,
  inks,
} from "./board-tools.js";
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
function Marks({ shapes, orientation }) {
  return (
    <svg className="plan-overlay" aria-hidden="true" viewBox="0 0 8 8">
      {shapes.map(({ from, to, ink }, i) => {
        const [x, y] = coords(from, orientation).map((n) => n + 0.5),
          [tx, ty] = coords(to, orientation).map((n) => n + 0.5),
          color = inks[ink];
        if (from === to)
          return (
            <circle
              key={i}
              data-mark="circle"
              cx={x}
              cy={y}
              r=".45"
              fill="none"
              stroke={color}
              strokeWidth=".078"
            />
          );
        const dx = tx - x,
          dy = ty - y,
          len = Math.hypot(dx, dy),
          a = dx / len,
          b = dy / len,
          baseX = tx - 0.39 * a,
          baseY = ty - 0.39 * b;
        return (
          <g key={i} data-mark="arrow" fill={color}>
            <line
              x1={x}
              y1={y}
              x2={baseX + 0.03 * a}
              y2={baseY + 0.03 * b}
              stroke={color}
              strokeWidth=".16"
              strokeLinecap="round"
            />
            <polygon
              points={[
                [tx, ty],
                [baseX - 0.22 * b, baseY + 0.22 * a],
                [baseX + 0.22 * b, baseY - 0.22 * a],
              ]
                .map((v) => v.join(","))
                .join(" ")}
            />
          </g>
        );
      })}
    </svg>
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
  player,
  canQueue,
  ply,
  queueEnabled,
  playing,
  connected = true,
  duration = 260,
  drawMode = false,
  ink = "green",
  onNotice,
}) {
  const game = useMemo(() => new Chess(fen), [fen]);
  const board = useRef(null),
    previous = useRef(null),
    gesture = useRef(null),
    lastDragged = useRef(null),
    suppressedClick = useRef(false),
    queueRef = useRef(null);
  const [selected, select] = useState(null),
    [promote, setPromote] = useState(null),
    [marks, setMarks] = useState({ fen, items: [] }),
    [draft, setDraft] = useState(null),
    [drag, setDrag] = useState(null),
    [queued, setQueued] = useState(null);
  const markList = marks.fen === fen ? marks.items : [];
  const pick = selected?.fen === fen ? selected.from : null;
  const movable = canMove ? game.turn() : canQueue ? player : null;
  const targets = useMemo(
    () =>
      !pick
        ? []
        : canMove
          ? game.moves({ square: pick, verbose: true }).map((m) => m.to)
          : canQueue
            ? premoveSquares(game, pick, player)
            : [],
    [pick, canMove, canQueue, game, player],
  );
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { onMove, onNotice };
  });
  function putQueue(q) {
    queueRef.current = q;
    setQueued(q);
  }
  useEffect(() => {
    const q = queueRef.current;
    if (!q) return;
    if (
      !playing ||
      !connected ||
      !queueEnabled ||
      ply < q.ply ||
      ply > q.ply + 1
    ) {
      putQueue(null);
      return;
    }
    if (ply === q.ply) return;
    putQueue(null);
    if (canMove && checkQueued(game, q, ply, player))
      latest.current.onMove({
        from: q.from,
        to: q.to,
        ...(q.promotion ? { promotion: q.promotion } : {}),
      });
    else latest.current.onNotice("Premove cancelled: the position changed.");
  }, [ply, game, player, playing, connected, canMove, queueEnabled]);
  useEffect(() => {
    function esc(e) {
      if (e.key === "Escape") {
        putQueue(null);
        select(null);
        setDraft(null);
        setMarks({ fen, items: [] });
        gesture.current = null;
        setDrag(null);
      }
    }
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [fen]);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { game, fen, orientation };
    if (
      !duration ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
      !prior ||
      ply !== prior.ply + 1
    ) {
      previous.current.ply = ply;
      return;
    }
    previous.current.ply = ply;
    const els = [];
    for (const [from, to] of slidePairs(prior, game, last, orientation)) {
      if (
        lastDragged.current?.from === from &&
        lastDragged.current.to === to &&
        lastDragged.current.fen === prior.fen
      )
        continue;
      const img = board.current?.querySelector?.(
        '[data-square="' + to + '"] img',
      );
      if (!img?.animate) continue;
      const [x, y] = coords(from, orientation),
        [tx, ty] = coords(to, orientation),
        tile = board.current.getBoundingClientRect().width / 8;
      img.parentElement.dataset.sliding = "true";
      const anim = img.animate(
        [
          {
            transform:
              "translate(" + (x - tx) * tile + "px," + (y - ty) * tile + "px)",
          },
          { transform: "translate(0,0)" },
        ],
        { duration, easing: "cubic-bezier(.24,.04,.34,1)", fill: "none" },
      );
      const clear = () => {
        delete img.parentElement?.dataset.sliding;
      };
      anim.onfinish = clear;
      anim.oncancel = clear;
      els.push(anim);
    }
    lastDragged.current = null;
    return () => els.forEach((a) => a.cancel());
  }, [fen, game, orientation, last?.from, last?.to, ply, duration]); // eslint-disable-line react-hooks/exhaustive-deps
  function deliver(from, to, promotion, pre) {
    const m = { from, to, ...(promotion ? { promotion } : {}) };
    if (pre) putQueue({ ...m, ply });
    else onMove(m);
    select(null);
  }
  function move(from, to, wasDrag = false) {
    if (!movable || !from || !to || from === to) return false;
    const pre = !canMove && canQueue;
    const ok = pre
      ? premoveSquares(game, from, player).includes(to)
      : game.moves({ square: from, verbose: true }).some((m) => m.to === to);
    if (!ok) return false;
    const p = game.get(from);
    if (!p || p.color !== movable) return false;
    if (wasDrag && !pre) lastDragged.current = { from, to, fen };
    if (p.type === "p" && /[18]$/.test(to))
      setPromote({ from, to, fen, pre, color: p.color });
    else deliver(from, to, undefined, pre);
    return true;
  }
  function tap(sq) {
    if (drawMode) return;
    setMarks({ fen, items: [] });
    if (!movable) return;
    if (pick && targets.includes(sq) && move(pick, sq)) return;
    if (queued) putQueue(null);
    select(
      pick !== sq && game.get(sq)?.color === movable ? { from: sq, fen } : null,
    );
  }
  function over(e) {
    const r = board.current.getBoundingClientRect();
    return squareAt(
      Math.floor(((e.clientX - r.left) * 8) / r.width),
      Math.floor(((e.clientY - r.top) * 8) / r.height),
      orientation,
    );
  }
  function down(e, sq) {
    if (gesture.current) return;
    const drawing =
      e.button === 2 || (e.button === 0 && (drawMode || e.shiftKey));
    if (!drawing && e.button !== 0) return;
    suppressedClick.current = false;
    if (!drawing && (!movable || game.get(sq)?.color !== movable)) return;
    if (drawing) {
      e.preventDefault();
      if (queued) putQueue(null);
    }
    const g = {
      from: sq,
      piece: game.get(sq),
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      fen,
      drawing,
      ink:
        e.ctrlKey || e.metaKey
          ? "red"
          : e.altKey
            ? "blue"
            : e.shiftKey && !drawMode
              ? "gold"
              : ink,
      orientation,
    };
    gesture.current = g;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (drawing) setDraft({ from: sq, to: sq, ink: g.ink });
  }
  function pointerMove(e) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    if (g.fen !== fen || g.orientation !== orientation) {
      gesture.current = null;
      setDraft(null);
      setDrag(null);
      return;
    }
    const to = over(e);
    if (g.drawing) {
      if (to) setDraft({ from: g.from, to, ink: g.ink });
      return;
    }
    if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 4)
      return;
    g.moved = true;
    const r = board.current.getBoundingClientRect();
    setDrag({
      from: g.from,
      p: g.piece,
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      fen,
    });
    select({ from: g.from, fen });
  }
  function up(e) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    if (g.drawing || g.moved) {
      suppressedClick.current = true;
      e.preventDefault();
      const to = over(e);
      if (g.fen === fen && g.orientation === orientation && to) {
        if (g.drawing)
          setMarks((old) => ({
            fen,
            items: toggleMark(old.fen === fen ? old.items : [], {
              from: g.from,
              to,
              ink: g.ink,
            }),
          }));
        else move(g.from, to, true);
      }
    }
    setDraft(null);
    setDrag(null);
  }
  const files = orientation === "w" ? "abcdefgh" : "hgfedcba",
    ranks = orientation === "w" ? "87654321" : "12345678";
  return (
    <>
      <div className={"board-frame" + (drawMode ? " drawing" : "")}>
        <div
          className="board"
          ref={board}
          role="group"
          aria-label="Chessboard"
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={pointerMove}
          onPointerUp={up}
          onPointerCancel={() => {
            gesture.current = null;
            setDrag(null);
            setDraft(null);
            suppressedClick.current = true;
          }}
        >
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
                    (last && [last.from, last.to].includes(sq) ? " last" : "") +
                    (pick === sq ? " selected" : "") +
                    (hint && [hint.from, hint.to].includes(sq) ? " hint" : "") +
                    (queued && [queued.from, queued.to].includes(sq)
                      ? " queued"
                      : "") +
                    (p?.type === "k" &&
                    p.color === game.turn() &&
                    game.isCheck()
                      ? " check"
                      : "") +
                    (drag?.from === sq && drag.fen === fen ? " lifted" : "")
                  }
                  onPointerDown={(e) => down(e, sq)}
                  onClick={(e) => {
                    if (suppressedClick.current && e.detail !== 0) {
                      suppressedClick.current = false;
                      return;
                    }
                    tap(sq);
                  }}
                  onKeyDown={(e) => {
                    const d = {
                      ArrowUp: [0, -1],
                      ArrowDown: [0, 1],
                      ArrowLeft: [-1, 0],
                      ArrowRight: [1, 0],
                    }[e.key];
                    if (d) {
                      e.preventDefault();
                      const target = squareAt(x + d[0], y + d[1], orientation);
                      if (target)
                        board.current
                          .querySelector('[data-square="' + target + '"]')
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
        <Marks
          shapes={
            draft
              ? [
                  ...markList.filter(
                    (m) => m.from !== draft.from || m.to !== draft.to,
                  ),
                  draft,
                ]
              : markList
          }
          orientation={orientation}
        />
        {drag && drag.fen === fen && (
          <div className="drag-ghost" style={{ left: drag.x, top: drag.y }}>
            <Piece type={drag.p.type} color={drag.p.color} />
          </div>
        )}
      </div>
      {queued && (
        <div className="queued-strip">
          <span>
            Premove · {queued.from} → {queued.to}
            {queued.promotion ? " = " + queued.promotion.toUpperCase() : ""}
          </span>
          <button onClick={() => putQueue(null)}>Cancel</button>
        </div>
      )}
      {promote && promote.fen === fen && (
        <Modal
          title={promote.pre ? "Premove promotion" : "Promote your pawn"}
          close={() => setPromote(null)}
        >
          <div className="promotions">
            {["q", "r", "b", "n"].map((t) => (
              <button
                key={t}
                aria-label={"Promote to " + names[t]}
                onClick={() => {
                  deliver(promote.from, promote.to, t, promote.pre);
                  setPromote(null);
                }}
              >
                <Piece color={promote.color} type={t} />
                {names[t]}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
