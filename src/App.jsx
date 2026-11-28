import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { Chess } from "chess.js";
import Board from "./pond/Board.jsx";
import { palettes, opponents, inks } from "./pond/board-tools.js";
import {
  newGame,
  moveLocal,
  tickLocal,
  endLocal,
  clockAt,
} from "./pond/local.js";
import { playBoardSound } from "./pond/sound.js";
import Bot from "./pond/bot.worker.js?worker&inline";
import { useRooms } from "./pond/rooms.js";
import { Icon, IconButton, Modal } from "./pond/ui.jsx";
import { asset, side, fmt, read, save, download } from "./pond/util.js";
import "./App.css";

const modes = { bot: "Pond Bot", online: "Online", local: "Pass & play" };
const times = {
  Untimed: [0, 0],
  "1 + 0": [1, 0],
  "1 + 1": [1, 1],
  "2 + 1": [2, 1],
  "3 + 0": [3, 0],
  "3 + 2": [3, 2],
  "5 + 0": [5, 0],
  "5 + 3": [5, 3],
  "10 + 0": [10, 0],
  "10 + 5": [10, 5],
  "15 + 10": [15, 10],
  "30 + 0": [30, 0],
  "30 + 20": [30, 20],
};
const levels = { easy: "Chill", medium: "Club", hard: "Expert" };
const blank = {
  mode: "bot",
  color: "w",
  level: "medium",
  timeMs: 0,
  incrementMs: 0,
};
function gameName(mode) {
  return mode === "bot"
    ? "Pond Bot"
    : mode === "online"
      ? "Online match"
      : "Pass & play";
}
function asPgn(game) {
  const g = new Chess();
  for (const m of game.moves) g.move(m);
  g.setHeader("Event", "The Pond • PEP Chess");
  g.setHeader("Result", game.result || "*");
  return g.pgn();
}
function resultTitle(g) {
  return g.result === "1-0"
    ? "White wins"
    : g.result === "0-1"
      ? "Black wins"
      : g.result === "1/2-1/2"
        ? "Draw"
        : "Game closed";
}
function Group({ label, children }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {children}
    </div>
  );
}
function Choices({ items, value, choose }) {
  return (
    <div className="choices">
      {items.map(([key, label]) => (
        <button
          type="button"
          key={key}
          className={value === key ? "chosen" : ""}
          aria-pressed={value === key}
          onClick={() => choose(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
function Player({ color, name, clock, active, bot, captures }) {
  return (
    <div className={"player " + (active ? "active" : "")}>
      <div className={"avatar " + (color === "b" ? "night" : "")}>
        {bot ? (
          <img
            src={asset(opponents[bot]?.portrait || "/pond/pepecoin.png")}
            alt=""
          />
        ) : (
          <Icon name="pawn" size={22} />
        )}
      </div>
      <div>
        <strong>{name}</strong>
        <small>
          {side(color)}
          {captures.length
            ? " · " +
              captures
                .map((c) => ({ p: "♟", n: "♞", b: "♝", r: "♜", q: "♛" })[c])
                .join("")
            : ""}
        </small>
      </div>
      <div className={"clock " + (active ? "ticking" : "")}>
        <Icon name="clock" size={15} />
        {clock}
      </div>
    </div>
  );
}
function Sheet({ moves, review, pick, exportGame }) {
  return (
    <section className="card sheet">
      <div className="card-title">
        <div>
          <Icon name="moves" />
          <h2>Move sheet</h2>
        </div>
        <IconButton
          icon="download"
          label="Download PGN"
          onClick={exportGame}
          disabled={!moves.length}
        />
      </div>
      {!moves.length ? (
        <p className="muted empty-sheet">Your moves will appear here.</p>
      ) : (
        <div className="notation" aria-label="Move history">
          {Array.from({ length: Math.ceil(moves.length / 2) }, (_, i) => (
            <div key={i}>
              <small>{i + 1}.</small>
              {[0, 1].map((d) => {
                const n = i * 2 + d;
                return moves[n] ? (
                  <button
                    className={
                      (review ?? moves.length) === n + 1 ? "viewing" : ""
                    }
                    key={d}
                    onClick={() => pick(n + 1)}
                  >
                    {moves[n].san}
                  </button>
                ) : (
                  <span key={d} />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
function loadTime(g) {
  return (
    Object.keys(times).find(
      (k) =>
        times[k][0] * 60000 === g.timeMs &&
        times[k][1] * 1000 === g.incrementMs,
    ) || "Untimed"
  );
}
function restored() {
  try {
    const g = read("game", null);
    if (g && new Chess(g.fen) && Array.isArray(g.moves) && g.clock) return g;
  } catch {
    /* This optional browser feature is unavailable. */
  }
  return newGame(blank);
}
export default function App() {
  const rooms = useRooms();
  const [game, setGame] = useState(restored),
    [armed, setArmed] = useState(() => read("armed", false)),
    [onlineView, setOnlineView] = useState(() => !!read("seat", null));
  const query = new URLSearchParams(location.search);
  const invite = query.get("game") || "";
  const depositLink = query.get("mode") === "deposit";
  const [setup, setSetup] = useState(() =>
      invite || depositLink ? "online" : game.mode,
    ),
    [level, setLevel] = useState(game.level || "medium"),
    [color, setColor] = useState(game.color || "w"),
    [time, setTime] = useState(() => loadTime(game));
  const [now, setNow] = useState(Date.now),
    [flip, setFlip] = useState(false),
    [review, setReview] = useState(null),
    [modal, setModal] = useState(""),
    [message, setMessage] = useState(""),
    [hint, setHint] = useState(null),
    [busy, setBusy] = useState(false);
  const [sound, setSound] = useState(() => read("boardSound", true)),
    [targets, setTargets] = useState(() => read("targets", true)),
    [palette, setPalette] = useState(() => read("palette", "pond"));
  const [archive, setArchive] = useState(() => read("archive", [])),
    [inspected, setInspected] = useState(null),
    [joinId, setJoinId] = useState(invite),
    [stake, setStake] = useState(""),
    [address, setAddress] = useState(""),
    [preview, setPreview] = useState(null);
  const [configure, setConfigure] = useState(() => !!invite || depositLink);
  const [roomType, setRoomType] = useState(depositLink ? "deposit" : "free");
  const [motion, setMotion] = useState(() => read("motion", "smooth"));
  const [premove, setPremove] = useState(() => read("premove", true));
  const [boardSize, setBoardSize] = useState(() => read("boardSize", "large"));
  const [drawMode, setDrawMode] = useState(false),
    [ink, setInk] = useState("green"),
    [focus, setFocus] = useState(false);
  const [drawEpoch, setDrawEpoch] = useState(0);
  const [quickThemes, setQuickThemes] = useState(false);
  useEffect(() => {
    save("motion", motion);
    save("premove", premove);
    save("boardSize", boardSize);
  }, [motion, premove, boardSize]);
  useEffect(() => {
    if (!focus) return;
    const exit = (e) => {
      if (e.key === "Escape") setFocus(false);
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [focus]);
  const wallet = rooms.health?.stakingAvailable === true;
  const handoff = rooms.health?.depositGameUrl;
  const amountOkay =
    /^(?:[1-9]\d{0,6}|10000000)(?:\.\d{1,8})?$/.test(stake.trim()) &&
    Number(stake) <= 10000000;
  const ctx = useRef(null),
    hintWorker = useRef(null);
  const online = Boolean(onlineView && rooms.session && rooms.state);
  const active = online
    ? { ...rooms.state, mode: "online", id: rooms.state.gameId }
    : game;
  const showSetup = configure || (!online && !armed && game.moves.length === 0);
  const player = online
    ? rooms.session.color === "black"
      ? "b"
      : "w"
    : game.color;
  const orientation = (flip ? (player === "w" ? "b" : "w") : player) || "w";
  const moves = active.moves;
  const ply = review === null ? moves.length : Math.min(review, moves.length);
  const fen = useMemo(() => {
    if (ply === moves.length) return active.fen;
    if (ply && moves[ply - 1].after) return moves[ply - 1].after;
    const c = new Chess();
    for (const m of moves.slice(0, ply)) c.move(m);
    return c.fen();
  }, [active.fen, moves, ply]);
  const live = ply === moves.length,
    canMove =
      live &&
      active.status === "playing" &&
      (!online
        ? game.mode === "local" || game.turn === player
        : rooms.connected && active.turn === player);
  const displayClock = online ? { ...active.clock } : clockAt(game, now);
  if (online && active.clock.running) {
    const key = active.clock.active === "w" ? "whiteMs" : "blackMs";
    displayClock[key] = Math.max(
      0,
      displayClock[key] - Math.max(0, now - (active.received || now)),
    );
  }
  const opposite = orientation === "w" ? "b" : "w";
  function who(c) {
    if (online) return c === player ? "You" : "Opponent";
    return game.mode === "bot"
      ? c === game.color
        ? "You"
        : opponents[game.level].name
      : side(c) + " player";
  }
  const lastAudioPosition = useRef(null);
  function unlock() {
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!ctx.current && Context) ctx.current = new Context();
      if (ctx.current?.state === "suspended") ctx.current.resume().catch(() => {});
    } catch {
      /* Play remains available when the browser blocks audio. */
    }
  }
  useEffect(() => {
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      setGame((g) => tickLocal(g, n));
    }, 250);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    save("game", game);
    save("armed", armed);
  }, [game, armed]);
  useEffect(() => {
    save("targets", targets);
    save("palette", palette);
  }, [targets, palette]);
  useEffect(() => {
    setHint(null);
    hintWorker.current?.terminate();
    hintWorker.current = null;
    return () => hintWorker.current?.terminate();
  }, [fen]);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(""), 5000);
    return () => clearTimeout(t);
  }, [message]);
  useEffect(() => {
    if (
      !armed ||
      online ||
      game.mode !== "bot" ||
      game.turn === game.color ||
      game.status !== "playing"
    )
      return;
    const worker = new Bot();
    const position = game.fen;
    const startTime = Date.now();
    let replyTimer;
    worker.onmessage = (e) => {
      if (e.data)
        replyTimer = setTimeout(
          () =>
            setGame((g) =>
              g.fen === position && g.id === game.id
                ? moveLocal(g, e.data, Date.now())
                : g,
            ),
          Math.max(
            0,
            (game.timeMs && game.timeMs <= 120000 ? 420 : 900) -
              (Date.now() - startTime),
          ),
        );
    };
    worker.onerror = () =>
      setMessage("The bot could not move. Reload to retry.");
    worker.postMessage({
      fen: position,
      level: game.level,
      previousPositions: [game.initialFen, ...game.moves.map((m) => m.after)],
    });
    return () => {
      clearTimeout(replyTimer);
      worker.terminate();
    };
  }, [
    armed,
    online,
    game.initialFen,
    game.moves,
    game.fen,
    game.turn,
    game.color,
    game.level,
    game.timeMs,
    game.mode,
    game.id,
    game.status,
  ]);
  useEffect(() => {
    if (active.status !== "ended" || !active.id) return;
    setArchive((old) => {
      if (old.some((g) => g.id === active.id)) return old;
      const entries = [
        {
          id: active.id,
          when: Date.now(),
          mode: active.mode,
          moves: active.moves,
          result: active.result,
          reason: active.reason,
        },
        ...old,
      ].slice(0, 40);
      save("archive", entries);
      return entries;
    });
  }, [
    active.status,
    active.id,
    active.mode,
    active.moves,
    active.result,
    active.reason,
  ]);
  useEffect(() => {
    if (rooms.error) setMessage(rooms.error);
  }, [rooms.error]);
  useEffect(() => {
    const previous = lastAudioPosition.current;
    lastAudioPosition.current = { id: active.id, ply: moves.length };
    if (
      !sound || !live || !previous ||
      previous.id !== active.id || moves.length !== previous.ply + 1
    ) return;
    const move = moves[moves.length - 1];
    playBoardSound(ctx.current, Boolean(move.captured || move.san?.includes("x")));
  }, [active.id, moves, sound, live]);
  function pick(n) {
    setReview(n >= moves.length ? null : Math.max(0, n));
  }
  async function act(type, payload) {
    try {
      await rooms.action(type, payload);
    } catch (e) {
      setMessage(e.message);
    }
  }
  function move(m) {
    if (!canMove) return;
    if (sound) unlock();
    setReview(null);
    if (online) {
      act("move", m);
      return;
    }
    setArmed(true);
    setConfigure(false);
    setGame((g) => moveLocal(g, m, Date.now()));
  }
  function start() {
    if (sound) unlock();
    const [mins, inc] = times[time];
    const c = color === "random" ? (Math.random() < 0.5 ? "w" : "b") : color;
    setGame(
      newGame({
        mode: setup,
        color: c,
        level,
        timeMs: mins * 60000,
        incrementMs: inc * 1000,
      }),
    );
    setArmed(true);
    setConfigure(false);
    setOnlineView(false);
    setReview(null);
    setFlip(false);
    setModal("");
    setMessage("");
  }
  function launch() {
    if (setup === "online") {
      roomEnter(false);
      return;
    }
    if ((armed || game.moves.length) && game.status === "playing" && !online) {
      setModal("replace");
      return;
    }
    start();
  }
  async function roomEnter(join) {
    if (
      rooms.session &&
      (!rooms.state ||
        rooms.state.status !== "ended" ||
        (rooms.state.pep?.stake &&
          !["settled", "aborted"].includes(rooms.state.pep.status)))
    ) {
      setOnlineView(true);
      setConfigure(false);
      setMessage("Resumed your existing room.");
      return;
    }
    setBusy(true);
    try {
      let id;
      if (join) {
        id = joinId.trim();
        try {
          id = new URL(id).searchParams.get("game") || id;
        } catch {
          /* This optional browser feature is unavailable. */
        }
        if (!id) throw Error("Enter an invite code or link.");
        if (preview?.id !== id) {
          const r = await fetch(
            (import.meta.env.VITE_MP_SERVER_URL || "") +
              "/api/games/" +
              encodeURIComponent(id),
          );
          if (!r.ok) throw Error("Room could not be found.");
          const s = await r.json();
          setPreview({
            id,
            stake: s.pep?.stake,
            chain: s.pep?.chain,
            clock: s.clock,
          });
          setModal("join");
          return;
        }
      }
      const [mins, inc] = times[time === "Untimed" ? "5 + 0" : time];
      await rooms.enter(
        {
          colorPref:
            color === "random" ? "random" : color === "w" ? "white" : "black",
          timeMs: mins * 60000,
          incrementMs: inc * 1000,
          stake: join || roomType !== "deposit" ? undefined : stake.trim(),
          expectedStake: join ? preview?.stake || 0 : undefined,
          expectedChain: join ? preview?.chain : undefined,
        },
        id,
      );
      setOnlineView(true);
      setConfigure(false);
      setReview(null);
      setFlip(false);
      setModal("");
      setPreview(null);
      setAddress("");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  function getHint() {
    if (!canMove || online) return;
    hintWorker.current?.terminate();
    const w = new Bot();
    hintWorker.current = w;
    w.onmessage = (e) => {
      if (e.data) {
        setHint(e.data);
        setMessage("Hint: " + e.data.from + " to " + e.data.to + ".");
      }
      w.terminate();
    };
    w.postMessage({ fen, level: "medium" });
  }
  function playerRow(c) {
    const ck = c === "w" ? "whiteMs" : "blackMs";
    return (
      <Player
        color={c}
        name={who(c)}
        bot={
          !online && game.mode === "bot" && c !== game.color ? game.level : null
        }
        captures={moves
          .slice(0, ply)
          .filter((m) => m.color === c && m.captured)
          .map((m) => m.captured)}
        clock={active.clock.initialMs ? fmt(displayClock[ck]) : "∞"}
        active={active.status === "playing" && active.turn === c}
      />
    );
  }
  const status = !live
    ? "Reviewing move " + ply
    : active.status === "ended"
      ? resultTitle(active) + " · " + active.reason
      : active.status === "waiting"
        ? "Waiting for a friend"
        : active.status === "funding"
          ? "Waiting for match funding"
          : (new Chess(active.fen).isCheck() ? "Check · " : "") +
            side(active.turn) +
            " to move";
  const share = rooms.session
    ? location.origin +
      location.pathname +
      "?game=" +
      encodeURIComponent(rooms.session.gameId)
    : "";
  function copy(txt) {
    navigator.clipboard
      ?.writeText(txt)
      .then(() => setMessage("Copied."))
      .catch(() => setMessage(txt)) || setMessage(txt);
  }
  return (
    <div
      onPointerDownCapture={sound ? unlock : undefined}
      onKeyDownCapture={sound ? unlock : undefined}
      onClickCapture={sound ? unlock : undefined}
      className={
        "app theme-" +
        palette +
        " size-" +
        boardSize +
        (focus ? " board-focus" : "")
      }
      style={{
        "--lightsq": (palettes[palette] || palettes.pond)[1],
        "--darksq": (palettes[palette] || palettes.pond)[2],
      }}
    >
      <header className="mast">
        <div className="mast-in">
          <a className="brand" href="#play" onClick={() => setModal("")}>
            <img src={asset("/pond/pepecoin.png")} alt="" />
            <b>
              PEP <em>CHESS</em>
            </b>
          </a>
          <nav>
            <button
              className="current"
              onClick={() => {
                setModal("");
                document.getElementById("play")?.scrollIntoView();
              }}
            >
              <Icon name="game" />
              Play
            </button>
            <button onClick={() => setModal("archive")}>
              <Icon name="archive" />
              Archive
            </button>
          </nav>
          <div className="head-tools">
            <IconButton
              icon={sound ? "volume" : "mute"}
              label={sound ? "Mute sound" : "Enable sound"}
              onClick={() => {
                if (!sound) unlock();
                save("boardSound", !sound);
                setSound(!sound);
              }}
            />
            <IconButton
              icon="help"
              label="How to play"
              onClick={() => setModal("help")}
            />
          </div>
        </div>
      </header>
      <main>
        <section
          className="hero"
          style={{
            backgroundImage: 'url("' + asset("/pond/arena.webp") + '")',
          }}
        >
          <div className="hero-words">
            <div className="eyebrow">
              <i />
              PEPECOIN NETWORK
            </div>
            <h1>
              The Pond<span>.</span>
            </h1>
            <p>Challenge the Pond Bot or pull up a board with a fren.</p>
          </div>
        </section>
        <div className="arena" id="play">
          <section className="table">
            <div className="table-heading">
              <span>
                <span className="board-mark">▦</span> Chessboard
              </span>
              <div className="board-nav">
                <button
                  className="theme-trigger"
                  aria-label="Board colours"
                  title="Board colours"
                  aria-expanded={quickThemes}
                  onClick={() => setQuickThemes(!quickThemes)}
                >
                  <i className="swatch" />
                </button>
                <button className="subtle" onClick={() => setModal("display")}>
                  Board settings
                </button>
                <button
                  className="subtle"
                  aria-pressed={focus}
                  onClick={() => {
                    setFocus(!focus);
                    if (!focus) window.scrollTo?.(0, 0);
                  }}
                >
                  {focus ? "Exit focus" : "Focus"}
                </button>
              </div>
            </div>
            {quickThemes && (
              <div className="quick-palettes">
                {Object.entries(palettes).map(([id, [label, a, b]]) => (
                  <button
                    type="button"
                    key={id}
                    aria-label={"Use " + label + " board"}
                    title={label}
                    aria-pressed={id === palette}
                    onClick={() => {
                      setPalette(id);
                      setQuickThemes(false);
                    }}
                    style={{ "--sw1": a, "--sw2": b }}
                  >
                    <i className="swatch" />
                  </button>
                ))}
              </div>
            )}
            {playerRow(opposite)}
            <Board
              key={active.id + ":" + drawEpoch}
              player={player}
              canQueue={
                premove &&
                live &&
                active.status === "playing" &&
                (online ? rooms.connected : game.mode === "bot" && armed) &&
                active.turn !== player
              }
              queueEnabled={premove}
              playing={live && active.status === "playing"}
              connected={!online || rooms.connected}
              ply={ply}
              duration={
                { off: 0, quick: 150, smooth: 280, slow: 420 }[motion] ?? 280
              }
              drawMode={drawMode}
              ink={ink}
              onNotice={setMessage}
              fen={fen}
              orientation={orientation}
              canMove={canMove}
              last={moves[ply - 1]}
              hint={hint}
              onMove={move}
              showTargets={targets}
            />
            {playerRow(orientation)}
            <div className="board-bar">
              <strong role="status">
                <i /> {status}
              </strong>
              <div>
                <IconButton
                  icon="flip"
                  label="Flip board"
                  onClick={() => setFlip(!flip)}
                />
                {!online && (
                  <IconButton
                    icon="bulb"
                    label="Show a move hint"
                    disabled={!canMove}
                    onClick={getHint}
                  />
                )}
                <IconButton
                  icon="prev"
                  label="Previous position"
                  disabled={!ply}
                  onClick={() => pick(ply - 1)}
                />
                <IconButton
                  icon="next"
                  label="Next position"
                  disabled={live}
                  onClick={() => pick(ply + 1)}
                />
              </div>
            </div>
            <div className="plan-tools">
              <button
                className={"tool-toggle" + (drawMode ? " on" : "")}
                aria-pressed={drawMode}
                onClick={() => setDrawMode(!drawMode)}
              >
                <Icon name="draw" />
                Draw
              </button>
              {drawMode ? (
                <>
                  <div className="ink-choices">
                    {Object.entries(inks).map(([k, c]) => (
                      <button
                        key={k}
                        aria-label={k + " ink"}
                        aria-pressed={ink === k}
                        onClick={() => setInk(k)}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                  <button
                    className="subtle"
                    onClick={() => setDrawEpoch((x) => x + 1)}
                  >
                    Clear
                  </button>
                </>
              ) : (
                <small>
                  Right-drag for an arrow · right-click for a circle
                </small>
              )}
            </div>
            {!live && (
              <button
                className="secondary full"
                onClick={() => setReview(null)}
              >
                Return to live board
              </button>
            )}
          </section>
          <aside>
            <section className="card setup">
              <div className="card-title">
                <div>
                  <Icon name="game" />
                  <h2>
                    {showSetup
                      ? "Game room"
                      : gameName(online ? "online" : game.mode)}
                  </h2>
                </div>
                {!showSetup && (
                  <button className="subtle" onClick={() => setConfigure(true)}>
                    New match
                  </button>
                )}
              </div>
              {showSetup ? (
                <>
                  <Group label="Play mode">
                    <div className="mode-tabs">
                      {Object.entries(modes).map(([k, v]) => (
                        <button
                          key={k}
                          aria-pressed={setup === k}
                          className={setup === k ? "selected" : ""}
                          onClick={() => setSetup(k)}
                        >
                          <Icon name={k} />
                          {v}
                        </button>
                      ))}
                    </div>
                  </Group>
                  {setup === "bot" && (
                    <Group label="Choose your opponent">
                      <div className="bot-lineup">
                        {Object.entries(opponents).map(([k, o]) => (
                          <button
                            key={k}
                            aria-pressed={level === k}
                            className={level === k ? "active" : ""}
                            onClick={() => setLevel(k)}
                          >
                            <img src={asset(o.portrait)} alt="" />
                            <strong>{o.name}</strong>
                            <small>{o.tag}</small>
                          </button>
                        ))}
                      </div>
                      <p className="bot-notes">
                        {opponents[level].detail} <span>Elo: unrated.</span>
                      </p>
                    </Group>
                  )}
                  {setup === "online" && (
                    <Group label="Room type">
                      <Choices
                        items={[
                          ["free", "Free online"],
                          ["deposit", "PEP deposit"],
                        ]}
                        value={roomType}
                        choose={setRoomType}
                      />
                      {roomType === "free" ? (
                        <p className="choice-note">
                          Play a friend with no stake.
                        </p>
                      ) : (
                        <div className="deposit-info">
                          <img alt="" src={asset("/pond/pepecoin.png")} />
                          <div>
                            <strong>
                              {wallet
                                ? "PEP stake · " + rooms.health.chain
                                : handoff
                                  ? "PEP wallet server"
                                  : "Deposits unavailable here"}
                            </strong>
                            <p>
                              {wallet
                                ? "Agree a stake, invite your opponent and register your payout addresses. Each seat then gets its own deposit address."
                                : handoff
                                  ? "Continue to the configured game server to check its network and open a funded room."
                                  : window.POND_OFFLINE ||
                                      location.protocol === "file:"
                                    ? "This offline edition cannot receive PEP. Deposit matches require the wallet-enabled game server."
                                    : "This host has no connected Pepecoin wallet. Free online games are available. No deposit address has been issued."}
                            </p>
                            {!wallet && handoff && (
                              <a
                                className="external-room"
                                href={handoff + "/?mode=deposit"}
                              >
                                Open PEP deposit server ↗
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                    </Group>
                  )}
                  <div className="setup-grid">
                    <Group label="Clock">
                      <select
                        aria-label="Clock"
                        value={
                          setup === "online" && time === "Untimed"
                            ? "5 + 0"
                            : time
                        }
                        onChange={(e) => setTime(e.target.value)}
                      >
                        {Object.keys(times)
                          .filter((k) => setup !== "online" || k !== "Untimed")
                          .map((k) => (
                            <option key={k}>{k}</option>
                          ))}
                      </select>
                    </Group>
                    <Group
                      label={setup === "local" ? "Board side" : "Your side"}
                    >
                      <select
                        aria-label="Your side"
                        value={color}
                        onChange={(e) => setColor(e.target.value)}
                      >
                        <option value="w">White</option>
                        <option value="b">Black</option>
                        <option value="random">Random</option>
                      </select>
                    </Group>
                  </div>
                  {setup === "online" && roomType === "deposit" && wallet && (
                    <Group label={"Stake per player · " + rooms.health.chain}>
                      <input
                        aria-label="PEP stake per player"
                        placeholder="1 PEP minimum"
                        inputMode="decimal"
                        value={stake}
                        onChange={(e) => setStake(e.target.value)}
                      />
                      <small>
                        1 to 10,000,000 PEP per player. Network fees come from
                        payouts and refunds.
                      </small>
                    </Group>
                  )}
                  {setup !== "online" || rooms.health?.multiplayer ? (
                    <>
                      <button
                        className="primary full"
                        onClick={launch}
                        disabled={
                          busy ||
                          (setup === "online" &&
                            roomType === "deposit" &&
                            (!wallet || !amountOkay) &&
                            !(rooms.session && rooms.state?.status !== "ended"))
                        }
                      >
                        <Icon name="play" />
                        {setup === "online"
                          ? rooms.session && rooms.state?.status !== "ended"
                            ? "Resume room"
                            : roomType === "deposit"
                              ? wallet
                                ? "Create PEP room"
                                : "PEP deposits unavailable"
                              : "Create free room"
                          : setup === "bot"
                            ? "Play Pond Bot"
                            : "Start local game"}
                      </button>
                      {setup === "online" && (
                        <div className="join">
                          <input
                            aria-label="Invite code or link"
                            placeholder="Invite code or link"
                            value={joinId}
                            onChange={(e) => {
                              setJoinId(e.target.value);
                              setPreview(null);
                            }}
                          />
                          <button
                            className="secondary"
                            disabled={busy || !joinId.trim()}
                            onClick={() => roomEnter(true)}
                          >
                            Join
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="info">
                      {location.protocol === "file:" || window.POND_OFFLINE
                        ? "Online rooms are available in the hosted game."
                        : rooms.health === null
                          ? "Connecting to the game server…"
                          : "The room server is offline."}
                    </p>
                  )}
                  {configure && (online || armed) && (
                    <button
                      className="subtle full"
                      onClick={() => setConfigure(false)}
                    >
                      Back to current match
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="opponent">
                    <div className="op-icon">
                      {active.mode === "bot" ? (
                        <img
                          src={asset(opponents[game.level].portrait)}
                          alt=""
                        />
                      ) : (
                        <Icon name={online ? "online" : "local"} size={30} />
                      )}
                    </div>
                    <div>
                      <strong>
                        {online
                          ? "Friend room"
                          : game.mode === "bot"
                            ? opponents[game.level].name
                            : "Two players"}
                      </strong>
                      <small>
                        {online
                          ? rooms.connected
                            ? "Connected"
                            : "Reconnecting…"
                          : game.mode === "bot"
                            ? levels[game.level] + " · Elo: unrated"
                            : "On this device"}
                      </small>
                    </div>
                  </div>
                  <p className="game-status">{status}</p>
                  {online && (
                    <>
                      <Group label="Room invitation">
                        <div className="join">
                          <input
                            readOnly
                            aria-label="Room invite"
                            value={share}
                            onFocus={(e) => e.target.select()}
                          />
                          <IconButton
                            icon="clip"
                            label="Copy invite"
                            onClick={() => copy(share)}
                          />
                        </div>
                      </Group>
                      {active.pep?.stake && (
                        <div className="fund">
                          <b>
                            {active.pep.stake} PEP each ·{" "}
                            {active.pep.chain || rooms.health?.chain}
                          </b>
                          <p>{active.pep.status?.replaceAll("_", " ")}</p>
                          {!active.pep.matchId &&
                            (!active.pep[rooms.session.color + "AddressSet"] ||
                              active.pep.status === "awaiting_addresses") &&
                            active.status !== "ended" && (
                              <div className="join">
                                <input
                                  value={address}
                                  onChange={(e) => setAddress(e.target.value)}
                                  placeholder="Your payout address"
                                  aria-label="Payout address"
                                />
                                <button
                                  onClick={() =>
                                    act("set_pep_info", { address })
                                  }
                                >
                                  Set
                                </button>
                              </div>
                            )}
                          {active.pep.escrowAddress &&
                            active.status === "funding" && (
                              <>
                                <span>Your deposit address</span>
                                <code>{active.pep.escrowAddress}</code>
                                <button
                                  onClick={() => copy(active.pep.escrowAddress)}
                                >
                                  Copy address
                                </button>
                              </>
                            )}
                          <small>
                            White deposit {active.pep.whiteDeposit || 0} · Black
                            deposit {active.pep.blackDeposit || 0}. Fees come
                            from the payout or refund.
                          </small>
                          {active.pep.error && <p>{active.pep.error}</p>}
                          {active.pep.paymentMessage && (
                            <p>{active.pep.paymentMessage}</p>
                          )}
                          {active.pep.txIds?.map((id) => (
                            <code key={id}>{id}</code>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  {active.status === "playing" ? (
                    <div className="actions">
                      {online &&
                      active.drawOffer &&
                      active.drawOffer !== rooms.session.color ? (
                        <>
                          <button onClick={() => act("accept_draw")}>
                            Accept draw
                          </button>
                          <button onClick={() => act("decline_draw")}>
                            Decline
                          </button>
                        </>
                      ) : (
                        <>
                          {active.mode !== "bot" && (
                            <button
                              disabled={!!active.drawOffer}
                              onClick={() => setModal("draw")}
                            >
                              {active.drawOffer
                                ? "Draw offered"
                                : online
                                  ? "Offer draw"
                                  : "Agree draw"}
                            </button>
                          )}
                          <button onClick={() => setModal("resign")}>
                            <Icon name="flag" />
                            Resign
                          </button>
                        </>
                      )}
                    </div>
                  ) : online && active.status !== "ended" ? (
                    <button
                      className="secondary"
                      onClick={() => setModal("abort")}
                    >
                      Cancel room
                    </button>
                  ) : (
                    <button
                      className="primary full"
                      onClick={() => {
                        if (
                          online &&
                          (!active.pep?.stake ||
                            ["settled", "aborted"].includes(active.pep?.status))
                        ) {
                          rooms.forget();
                          setOnlineView(false);
                        }
                        setConfigure(true);
                      }}
                    >
                      New match
                    </button>
                  )}
                </>
              )}
            </section>
            <Sheet
              moves={moves}
              review={review}
              pick={pick}
              exportGame={() => download("pep-chess.pgn", asPgn(active))}
            />
          </aside>
        </div>
      </main>
      <footer>
        <b>PEP CHESS</b>
        <span>A Pepecoin community game</span>
        <button onClick={() => setModal("credits")}>Art credits</button>
      </footer>
      {message && (
        <div className="toast" role="status">
          {message}
          <IconButton icon="x" label="Dismiss" onClick={() => setMessage("")} />
        </div>
      )}
      {modal && (
        <Modal
          title={
            {
              archive: "Game archive",
              display: "Board settings",
              help: "How to play",
              credits: "Art credits",
              resign: "Resign this game?",
              draw: online ? "Offer a draw?" : "Agree to a draw?",
              replace: "Start a new match?",
              abort: "Cancel this room?",
              join: "Join this room?",
            }[modal] || "Game"
          }
          close={() => {
            setModal("");
            setInspected(null);
          }}
        >
          {modal === "archive" &&
            (archive.length ? (
              <>
                {archive.map((g) => (
                  <div key={g.id} className="archive-row">
                    <button
                      onClick={() =>
                        setInspected(inspected?.id === g.id ? null : g)
                      }
                    >
                      <strong>
                        {resultTitle(g)} · {gameName(g.mode)}
                      </strong>
                      <small>
                        {new Date(g.when).toLocaleDateString()} ·{" "}
                        {g.moves.length} plies · {g.reason}
                      </small>
                    </button>
                    <IconButton
                      icon="download"
                      label="Download archived PGN"
                      onClick={() =>
                        download("pond-" + g.id + ".pgn", asPgn(g))
                      }
                    />
                  </div>
                ))}
                {inspected && <pre>{asPgn(inspected)}</pre>}
              </>
            ) : (
              <p>
                Your completed games will appear here. You can revisit the
                notation or download a PGN.
              </p>
            ))}
          {modal === "display" && (
            <>
              <Group label="Board colours">
                <div className="palette-grid">
                  {Object.entries(palettes).map(([id, [name, a, b]]) => (
                    <button
                      key={id}
                      aria-pressed={palette === id}
                      onClick={() => setPalette(id)}
                      style={{ "--sw1": a, "--sw2": b }}
                    >
                      <i className="swatch" />
                      {name}
                    </button>
                  ))}
                </div>
              </Group>
              <Group label="Board size">
                <Choices
                  items={[
                    ["compact", "Compact"],
                    ["large", "Large"],
                    ["xl", "Extra large"],
                  ]}
                  value={boardSize}
                  choose={setBoardSize}
                />
              </Group>
              <Group label="Piece animation">
                <select
                  aria-label="Piece animation speed"
                  value={motion}
                  onChange={(e) => setMotion(e.target.value)}
                >
                  <option value="off">Off</option>
                  <option value="quick">Quick · 150 ms</option>
                  <option value="smooth">Smooth · 280 ms</option>
                  <option value="slow">Slow · 420 ms</option>
                </select>
              </Group>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={premove}
                  onChange={(e) => setPremove(e.target.checked)}
                />{" "}
                Allow one premove on my opponent’s turn
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={targets}
                  onChange={(e) => setTargets(e.target.checked)}
                />{" "}
                Show legal moves
              </label>
            </>
          )}
          {modal === "help" && (
            <>
              <p>
                Tap or drag a piece to a legal square. With a keyboard, focus a
                square, navigate with the arrow keys and press Enter to select
                or move.
              </p>
              <p>
                Right-drag between squares to draw an arrow, or right-click one
                square to circle it. Repeat the gesture to remove it. Use Draw
                and the ink buttons on touchscreens. Escape clears your marks
                and cancels a premove.
              </p>
              <p>
                During your opponent’s turn, select or drag one of your pieces
                to queue one move. It plays only if it is legal after the reply.
                Use Cancel to remove it.
              </p>
              <p>
                Use the lightbulb for a practice hint. Select a move in the
                sheet to review the board. Online rooms use an invite link and a
                server clock.
              </p>
            </>
          )}
          {modal === "credits" && (
            <p>
              Frog coin from the Pepecoin Network brand kit. The arena features
              an original frog chess illustration and three painted opponent
              portraits. Chess pieces by Cburnett. Fonts by the Barlow and DM
              Sans projects.
            </p>
          )}
          {modal === "join" && preview && (
            <>
              <p>
                {preview.stake
                  ? "Stake per player: " +
                    preview.stake +
                    " PEP on " +
                    (preview.chain || "the configured chain") +
                    ". Network fees are deducted from payouts or refunds."
                  : "This is a free room."}
              </p>
              <button
                className="primary full"
                disabled={busy}
                onClick={() => roomEnter(true)}
              >
                Join match
              </button>
            </>
          )}
          {modal === "replace" && (
            <>
              <p>Your current local game will be replaced.</p>
              <button className="primary full" onClick={start}>
                Start new match
              </button>
            </>
          )}
          {["abort", "resign", "draw"].includes(modal) && (
            <>
              <p>
                {modal === "abort"
                  ? "The room will close. Any eligible deposits will enter the refund process."
                  : modal === "resign"
                    ? "Your opponent will win."
                    : online
                      ? "Your opponent can accept or decline."
                      : "Both players must agree to end the match."}
              </p>
              <button
                className="primary full"
                onClick={() => {
                  if (online) act(modal === "draw" ? "offer_draw" : modal);
                  else
                    setGame((g) =>
                      endLocal(
                        g,
                        modal,
                        game.mode === "bot" ? game.color : game.turn,
                        Date.now(),
                      ),
                    );
                  setModal("");
                }}
              >
                Confirm
              </button>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
