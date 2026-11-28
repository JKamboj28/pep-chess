// The Lichess-style table beside the board: clocks, players, material
// difference and the move list.
import React, { useEffect, useRef } from "react";
import { clockText, emergencyMs, material } from "./clock.js";

const ROLE = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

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
