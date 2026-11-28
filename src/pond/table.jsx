// The Lichess-style table beside the board: clocks, players, material
// difference and the move list.
import React, { useEffect, useRef } from "react";

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const ROLE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

// Lichess clock text: h:mm:ss over an hour, m:ss, and tenths under 10 s.
export function clockText(ms) {
  const t = Math.max(0, ms);
  if (t < 10000) {
    const tenths = Math.floor(t / 100);
    return "0:0" + Math.floor(tenths / 10) + "." + (tenths % 10);
  }
  const total = Math.floor(t / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + s : m + ":" + s;
}

// Lichess's emergency threshold: 12.5% of the initial time, 10-60 s.
export function emergencyMs(initialMs) {
  return 1000 * Math.min(60, Math.max(10, (initialMs / 1000) * 0.125));
}

export function Clock({ ms, initialMs, running, position }) {
  if (!initialMs) return null;
  const emerg = ms < emergencyMs(initialMs);
  return (
    <div className={"rclock rclock-" + position + (running ? " running" : "") + (emerg ? " emerg" : "")}>
      <div className="bar" style={{ transform: "scaleX(" + Math.min(1, ms / initialMs) + ")" }} />
      <div className={"time" + (ms >= 3600000 ? " hour" : "")} aria-label={"Clock " + clockText(ms)}>
        {clockText(ms)}
      </div>
    </div>
  );
}

// Material imbalance computed from the position, like Lichess.
export function material(fen) {
  const count = { w: {}, b: {} };
  for (const ch of fen.split(" ")[0]) {
    const lower = ch.toLowerCase();
    if (!VALUE[lower]) continue;
    const side = ch === lower ? "b" : "w";
    count[side][lower] = (count[side][lower] || 0) + 1;
  }
  const diff = { w: [], b: [] };
  let score = 0;
  for (const r of ["q", "r", "b", "n", "p"]) {
    const d = (count.w[r] || 0) - (count.b[r] || 0);
    score += d * VALUE[r];
    for (let i = 0; i < Math.abs(d); i++) diff[d > 0 ? "w" : "b"].push(r);
  }
  return { diff, score };
}

export function Material({ fen, color }) {
  const { diff, score } = material(fen);
  const own = diff[color];
  const lead = color === "w" ? score : -score;
  return (
    <div className="material">
      {own.map((r, i) => (
        <span key={i} className={"mat pc " + ROLE[r] + " " + (color === "w" ? "black" : "white")} />
      ))}
      {lead > 0 && <span className="score">+{lead}</span>}
    </div>
  );
}

export function PlayerLine({ name, detail, portrait, online, position, color, fen, flag }) {
  return (
    <div className={"ruser ruser-" + position}>
      {online !== undefined && <i className={"line " + (online ? "on" : "off")} title={online ? "Connected" : "Offline"} />}
      {portrait ? <img className="ruser-pic" src={portrait} alt="" /> : <span className={"ruser-pic pc king " + (color === "w" ? "white" : "black")} />}
      <span className="ruser-name">{name}</span>
      {detail && <span className="ruser-detail">{detail}</span>}
      {flag}
      <Material fen={fen} color={color} />
    </div>
  );
}

export function MoveList({ moves, ply, onPick, result, reason }) {
  const box = useRef(null);
  useEffect(() => {
    const el = box.current?.querySelector(".active");
    if (el && box.current) {
      const top = el.offsetTop - box.current.clientHeight / 2 + el.clientHeight / 2;
      box.current.scrollTop = Math.max(0, top);
    } else if (box.current && ply === moves.length) box.current.scrollTop = box.current.scrollHeight;
  }, [ply, moves.length]);
  const rows = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push(
      <React.Fragment key={i}>
        <span className="idx">{i / 2 + 1}</span>
        {[0, 1].map((d) => {
          const n = i + d;
          if (!moves[n]) return <span key={d} className="mv empty" />;
          return (
            <span key={d} className={"mv" + (ply === n + 1 ? " active" : "")} onClick={() => onPick(n + 1)} role="button" tabIndex={-1}>
              {moves[n].san}
            </span>
          );
        })}
      </React.Fragment>,
    );
  }
  return (
    <div className="rmoves" ref={box} aria-label="Moves">
      <div className="moves-grid">{rows}</div>
      {result && (
        <div className="result-wrap">
          <p className="result">{result}</p>
          <p className="status">{reason}</p>
        </div>
      )}
      {!moves.length && !result && <p className="moves-empty">Make your first move.</p>}
    </div>
  );
}
