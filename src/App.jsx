import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess, DEFAULT_POSITION } from "chess.js";
import Board from "./pond/Board.jsx";
import { newGame, moveLocal, tickLocal, endLocal, clockAt, takebackLocal } from "./pond/local.js";
import { sound, SOUND_SETS } from "./pond/sound.js";
import { engine, LEVELS, levelInfo, normalizeLevel, uciToMove } from "./pond/engine.js";
import FallbackBot from "./pond/bot.worker.js?worker&inline";
import { useRooms } from "./pond/rooms.js";
import { Icon, IconButton, Modal } from "./pond/ui.jsx";
import { asset, read, save, download, fmtPep } from "./pond/util.js";
import { useSettings, ANIMATIONS } from "./pond/settings.js";
import { BOARDS, PIECE_SETS, themeCss } from "./pond/themes.js";
import { Clock, PlayerLine, MoveList } from "./pond/table.jsx";
import { emergencyMs } from "./pond/clock.js";
import PepPanel from "./pond/PepPanel.jsx";
import "@lichess-org/chessground/assets/chessground.base.css";
import "./App.css";

const SOURCE_URL = "https://github.com/JKamboj28/pep-chess";
const TIME_CONTROLS = [
  ["1+0", 1, 0, "Bullet"],
  ["2+1", 2, 1, "Bullet"],
  ["3+0", 3, 0, "Blitz"],
  ["3+2", 3, 2, "Blitz"],
  ["5+0", 5, 0, "Blitz"],
  ["5+3", 5, 3, "Blitz"],
  ["10+0", 10, 0, "Rapid"],
  ["10+5", 10, 5, "Rapid"],
  ["15+10", 15, 10, "Rapid"],
  ["30+0", 30, 0, "Classical"],
  ["30+20", 30, 20, "Classical"],
  ["unlimited", 0, 0, "Unlimited"],
];
const tcOf = (key) => TIME_CONTROLS.find((t) => t[0] === key) || TIME_CONTROLS[4];
const tcLabel = (initialMs, incMs) =>
  initialMs ? initialMs / 60000 + "+" + incMs / 1000 : "Unlimited";
const side = (c) => (c === "w" ? "White" : "Black");
const otherColor = (c) => (c === "w" ? "b" : "w");
const cgColor = (c) => (c === "w" ? "white" : "black");

function resultLine(result) {
  return result === "1-0" ? "1-0" : result === "0-1" ? "0-1" : result === "1/2-1/2" ? "½-½" : "";
}
function reasonLine(g) {
  const winner = g.result === "1-0" ? "White" : g.result === "0-1" ? "Black" : null;
  const reason = g.reason || "";
  if (reason === "aborted") return "Game aborted";
  if (!winner) return "Draw" + (reason ? " · " + reason : "");
  return winner + " is victorious" + (reason ? " · " + reason : "");
}
function asPgn(g) {
  const c = new Chess(g.initialFen || DEFAULT_POSITION);
  c.setHeader("Event", g.mode === "bot" ? "PEP Chess vs " + levelInfo(normalizeLevel(g.level)).name : "PEP Chess");
  c.setHeader("Site", typeof location !== "undefined" ? location.origin : "PEP Chess");
  c.setHeader("Date", new Date(g.when || Date.now()).toISOString().slice(0, 10).replaceAll("-", "."));
  for (const m of g.moves) c.move({ from: m.from, to: m.to, promotion: m.promotion });
  c.setHeader("Result", g.result || "*");
  return c.pgn();
}
function fenAt(initialFen, moves, ply) {
  const c = new Chess(initialFen || DEFAULT_POSITION);
  for (const m of moves.slice(0, ply)) c.move({ from: m.from, to: m.to, promotion: m.promotion });
  return c.fen();
}
function restoredGame() {
  try {
    const g = read("game", null);
    if (g && new Chess(g.fen) && Array.isArray(g.moves) && g.clock) return { ...g, level: normalizeLevel(g.level) };
  } catch {
    /* fall through */
  }
  return null;
}
const inviteParam = () => new URLSearchParams(location.search).get("game") || "";

export default function App() {
  const [settings, setSettings] = useSettings();
  const rooms = useRooms();
  const [game, setGame] = useState(restoredGame);
  const [screen, setScreen] = useState(() => {
    if (inviteParam()) return "lobby";
    if (read("seat", null)) return "game";
    const g = restoredGame();
    return g && g.status === "playing" && g.moves.length ? "game" : "lobby";
  });
  const [mode, setMode] = useState(() => {
    const g = restoredGame();
    const localLive = g && g.status === "playing" && g.moves.length > 0;
    if (read("seat", null) && !localLive) return "online";
    return localLive ? "local-game" : read("lastMode", "local-game");
  });
  const [dialog, setDialog] = useState(() => (inviteParam() ? "join" : ""));
  const [message, setMessage] = useState("");

  const [reviewGame, setReviewGame] = useState(null);

  useEffect(() => sound.configure({ set: settings.soundSet, volume: settings.volume }), [settings.soundSet, settings.volume]);
  useEffect(() => save("game", game), [game]);
  useEffect(() => save("lastMode", mode), [mode]);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(""), 4500);
    return () => clearTimeout(t);
  }, [message]);
  // Game-server errors are shown until dismissed or for a few seconds.
  const [seenError, setSeenError] = useState("");
  const serverError = rooms.error && rooms.error !== seenError ? rooms.error : "";
  useEffect(() => {
    if (!serverError) return;
    const t = setTimeout(() => setSeenError(serverError), 4500);
    return () => clearTimeout(t);
  }, [serverError]);
  const toast = message || serverError;

  const css = useMemo(() => themeCss(settings.board, settings.pieces, asset), [settings.board, settings.pieces]);
  const online = mode === "online" && Boolean(rooms.session && rooms.state);
  const onlineSession = Boolean(rooms.session);

  function copy(text) {
    const done = () => setMessage("Copied to clipboard.");
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => setMessage(text));
    else setMessage(text);
  }

  function startLocal(opts) {
    engine().newGame();
    const g = newGame({ ...opts, level: normalizeLevel(opts.level) });
    setGame(g);
    setMode("local-game");
    setScreen("game");
    setDialog("");
    setReviewGame(null);
    sound.play("genericNotify");
  }

  async function createRoom(opts) {
    if (rooms.session && rooms.state && (rooms.state.status !== "ended" || (rooms.state.pep?.stake && !["settled", "aborted"].includes(rooms.state.pep.status)))) {
      setMode("online");
      setScreen("game");
      setDialog("");
      setMessage("You already have an online room in progress. Finish or cancel it first.");
      return;
    }
    rooms.forget();
    await rooms.enter(opts);
    setMode("online");
    setScreen("game");
    setDialog("");
    setReviewGame(null);
  }

  async function joinRoom(id, body) {
    rooms.forget();
    await rooms.enter(body, id);
    history.replaceState(null, "", location.pathname);
    setMode("online");
    setScreen("game");
    setDialog("");
    setReviewGame(null);
  }

  // Archive finished games (local and online).
  const activeForArchive = online ? rooms.state : game;
  // Finished games are written to this browser's archive (localStorage).
  useEffect(() => {
    const g = activeForArchive;
    if (!g || g.status !== "ended") return;
    const id = online ? rooms.state.gameId : g.id;
    if (!id) return;
    {
      const old = read("archive", []);
      if (old.some((x) => x.id === id)) return;
      const entry = {
        id,
        when: Date.now(),
        mode: online ? (g.pep?.stake ? "pep" : "online") : g.mode,
        level: g.level,
        color: online ? (rooms.session.color === "black" ? "b" : "w") : g.color,
        initialFen: g.initialFen || DEFAULT_POSITION,
        moves: g.moves.map(({ from, to, san, promotion, captured, color }) => ({ from, to, san, promotion, captured, color })),
        result: g.result,
        reason: g.reason,
        stake: g.pep?.stake || null,
      };
      save("archive", [entry, ...old].slice(0, 60));
    }
  }, [activeForArchive?.status, activeForArchive?.result]); // eslint-disable-line react-hooks/exhaustive-deps

  const archive = read("archive", []);
  const inGame = screen === "game" && (reviewGame || (mode === "online" ? onlineSession : game));

  return (
    <div className={"app pond-board" + (inGame ? " in-game" : "")} style={{ "--zoom": settings.zoom }}>
      <style>{css}</style>
      <header className="site-header">
        <div className="site-header-in">
          <button className="brand" onClick={() => { setScreen("lobby"); setReviewGame(null); }} aria-label="PEP Chess home">
            <img src={asset("/pond/pepecoin.png")} alt="" />
            <span>
              PEP<b>Chess</b>
            </span>
          </button>
          <nav>
            <button className={screen === "lobby" ? "current" : ""} onClick={() => { setScreen("lobby"); setReviewGame(null); }}>
              Play
            </button>
            {(onlineSession || (game && game.status === "playing" && game.moves.length > 0)) && (
              <button
                className={screen === "game" && !reviewGame ? "current" : ""}
                onClick={() => {
                  setReviewGame(null);
                  const localLive = game && game.status === "playing" && game.moves.length > 0;
                  if (!localLive) setMode("online");
                  else if (!onlineSession) setMode("local-game");
                  setScreen("game");
                }}
              >
                <span className="wide-only">Current </span>game
              </button>
            )}
            <button onClick={() => setDialog("archive")}>Archive</button>
          </nav>
          <div className="head-tools">
            <IconButton
              icon={settings.soundSet === "silent" ? "mute" : "volume"}
              label={settings.soundSet === "silent" ? "Turn sound on" : "Mute sound"}
              onClick={() => setSettings({ soundSet: settings.soundSet === "silent" ? read("lastSoundSet", "pond") : (save("lastSoundSet", settings.soundSet), "silent") })}
            />
            <IconButton icon="gear" label="Board settings" onClick={() => setDialog("settings")} />
          </div>
        </div>
      </header>

      {screen === "lobby" || !inGame ? (
        <Lobby
          rooms={rooms}
          game={game}
          onlineSession={onlineSession}
          archive={archive}
          openDialog={setDialog}
          resumeLocal={() => { setMode("local-game"); setScreen("game"); }}
          resumeOnline={() => { setMode("online"); setScreen("game"); }}
          openArchived={(g) => { setReviewGame(g); setScreen("game"); }}
        />
      ) : reviewGame ? (
        <ReviewView g={reviewGame} settings={settings} setSettings={setSettings} onClose={() => { setReviewGame(null); setScreen("lobby"); }} onPgn={() => download("pep-chess-" + reviewGame.id + ".pgn", asPgn(reviewGame))} />
      ) : mode === "online" ? (
        <OnlineGame
          rooms={rooms}
          settings={settings}
          setSettings={setSettings}
          setMessage={setMessage}
          copy={copy}
          onLeave={() => { setScreen("lobby"); }}
          onNew={() => { rooms.forget(); setScreen("lobby"); }}
          openDialog={setDialog}
        />
      ) : (
        <LocalGame
          game={game}
          setGame={setGame}
          settings={settings}
          setSettings={setSettings}
          setMessage={setMessage}
          onRematch={() =>
            startLocal({
              mode: game.mode,
              color: game.mode === "bot" ? otherColor(game.color) : game.color,
              level: game.level,
              timeMs: game.timeMs,
              incrementMs: game.incrementMs,
            })
          }
          onNew={() => { setScreen("lobby"); setDialog(game.mode === "bot" ? "bot" : "local"); }}
        />
      )}

      <footer className="site-footer">
        <span>
          <b>PEP Chess</b> · The Pond · a Pepecoin community game
        </span>
        <span>
          <a href={SOURCE_URL} target="_blank" rel="noreferrer">Source code</a>
          {" · "}
          <button className="linkish" onClick={() => setDialog("credits")}>Credits &amp; licences</button>
        </span>
      </footer>

      {toast && (
        <div className="toast" role="status">
          {toast}
          <IconButton icon="x" label="Dismiss" onClick={() => { setMessage(""); setSeenError(rooms.error); }} />
        </div>
      )}

      {dialog === "settings" && <SettingsDialog settings={settings} setSettings={setSettings} close={() => setDialog("")} />}
      {["bot", "local", "free", "pep"].includes(dialog) && (
        <SetupDialog
          kind={dialog}
          rooms={rooms}
          close={() => setDialog("")}
          onLocal={startLocal}
          onRoom={createRoom}
          setMessage={setMessage}
        />
      )}
      {dialog === "join" && (
        <JoinDialog
          initial={inviteParam()}
          rooms={rooms}
          close={() => { setDialog(""); history.replaceState(null, "", location.pathname); }}
          onJoin={joinRoom}
          onResume={() => { setMode("online"); setScreen("game"); setDialog(""); history.replaceState(null, "", location.pathname); }}
        />
      )}
      {dialog === "archive" && (
        <Modal title="Game archive" close={() => setDialog("")}>
          {archive.length ? (
            <div className="archive-list">
              {archive.map((g) => (
                <div key={g.id} className="archive-row">
                  <button onClick={() => { setReviewGame(g); setScreen("game"); setDialog(""); }}>
                    <strong>
                      {resultLine(g.result) || "—"} · {g.mode === "bot" ? "vs " + levelInfo(normalizeLevel(g.level)).name : g.mode === "pep" ? "PEP wager (" + fmtPep(g.stake) + " PEP)" : g.mode === "online" ? "Online friend" : "Pass & play"}
                    </strong>
                    <small>
                      {new Date(g.when).toLocaleString("en-NZ", { dateStyle: "medium", timeStyle: "short" })} · {Math.ceil(g.moves.length / 2)} moves · {reasonLine(g)}
                    </small>
                  </button>
                  <IconButton icon="download" label="Download PGN" onClick={() => download("pep-chess-" + g.id + ".pgn", asPgn(g))} />
                </div>
              ))}
            </div>
          ) : (
            <p>Your finished games will appear here. Open one to replay it move by move or download its PGN.</p>
          )}
        </Modal>
      )}
      {dialog === "credits" && (
        <Modal title="Credits & licences" close={() => setDialog("")}>
          <p>
            Board and interaction: <a href="https://github.com/lichess-org/chessground">chessground</a> by the Lichess team (GPL-3.0-or-later).
            Engine: <a href="https://github.com/nmrugg/stockfish.js">Stockfish.js</a> / Stockfish (GPL-3.0). Rules: chess.js (BSD-2-Clause).
          </p>
          <p>
            Piece sets from the Lichess project: Cburnett and Merida (GPLv2+), Chessnut (Apache 2.0), Fantasy, Spatial and Celtic by Maurizio Monge (MIT),
            Pirouetti and Pixel (AGPLv3+), MPChess (GPLv3+), RhosGFX (CC0).
          </p>
          <p>
            Sounds: the “Pond” set is original to PEP Chess. The optional “Lichess SFX” set is by Enigmahack (AGPLv3+).
          </p>
          <p>
            Frog coin from the Pepecoin brand kit. Arena and opponent portraits are community artwork made for PEP Chess. Fonts: Barlow Condensed and DM Sans (SIL OFL).
          </p>
          <p>
            Because it uses GPL components, PEP Chess’s own code is published at <a href={SOURCE_URL}>{SOURCE_URL}</a>.
          </p>
        </Modal>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Lobby */

function Lobby({ rooms, game, onlineSession, archive, openDialog, resumeLocal, resumeOnline, openArchived }) {
  const wallet = rooms.health?.stakingAvailable === true;
  const serverUp = rooms.health?.multiplayer === true;
  const localInProgress = game && game.status === "playing" && game.moves.length > 0;
  const roomState = rooms.state;
  const roomOpen = onlineSession && roomState && (roomState.status !== "ended" || (roomState.pep?.stake && !["settled", "aborted"].includes(roomState.pep.status)));
  return (
    <main className="lobby">
      <section className="hero" style={{ backgroundImage: 'url("' + asset("/pond/arena.webp") + '")' }}>
        <div className="hero-words">
          <div className="eyebrow">
            <img src={asset("/pond/pepecoin.png")} alt="" /> PEPECOIN NETWORK
          </div>
          <h1>
            The Pond<span>.</span>
          </h1>
          <p>Lichess-grade chess for the Pepecoin community. Play the frogs, play a fren, or put PEP on the board.</p>
        </div>
      </section>

      {(localInProgress || roomOpen) && (
        <div className="resume-strip">
          {roomOpen && (
            <button className="resume" onClick={resumeOnline}>
              <Icon name="online" />
              <span>
                <b>{roomState.pep?.stake ? "Your PEP wager room" : "Your online game"}</b>
                <small>{roomState.status === "playing" ? "In progress · tap to return" : roomState.status === "ended" ? "Settlement in progress" : "Waiting · tap to return"}</small>
              </span>
            </button>
          )}
          {localInProgress && (
            <button className="resume" onClick={resumeLocal}>
              <img src={asset(game.mode === "bot" ? levelInfo(game.level).portrait : "/pond/pepecoin.png")} alt="" />
              <span>
                <b>{game.mode === "bot" ? "Continue vs " + levelInfo(game.level).name : "Continue pass & play"}</b>
                <small>Move {Math.floor(game.moves.length / 2) + 1} · {side(game.turn)} to play</small>
              </span>
            </button>
          )}
        </div>
      )}

      <section className="modes" aria-label="Choose how to play">
        <button className="mode-card bot" onClick={() => openDialog("bot")}>
          <img src={asset("/pond/bot-hard.webp")} alt="" />
          <span className="mode-text">
            <b>Play the computer</b>
            <small>Eight frogs from Tadpole to Frog King, powered by Stockfish at Lichess’s level settings.</small>
          </span>
        </button>
        <button className="mode-card free" onClick={() => openDialog("free")} disabled={!serverUp}>
          <span className="mode-icon"><Icon name="online" size={34} /></span>
          <span className="mode-text">
            <b>Play a fren online</b>
            <small>{serverUp ? "Free. Create a private room and send the invite link." : rooms.health === null ? "Connecting to the game server…" : "The game server is offline right now."}</small>
          </span>
          <em className="tag free">FREE</em>
        </button>
        <button className="mode-card pep" onClick={() => openDialog("pep")} disabled={!serverUp}>
          <span className="mode-icon coin"><img src={asset("/pond/pepecoin.png")} alt="" /></span>
          <span className="mode-text">
            <b>PEP wager match</b>
            <small>
              {wallet
                ? "Both players stake the same amount of PEP. The winner is paid automatically."
                : rooms.health === null
                  ? "Checking the PEP wallet…"
                  : "PEP deposits are not available on this server right now. Free games still work."}
            </small>
          </span>
          <em className={"tag " + (wallet ? "live" : "off")}>{wallet ? (rooms.health.chain === "main" ? "PEP" : "PEP · " + rooms.health.chain) : "OFFLINE"}</em>
        </button>
        <button className="mode-card local" onClick={() => openDialog("local")}>
          <span className="mode-icon"><Icon name="local" size={34} /></span>
          <span className="mode-text">
            <b>Pass &amp; play</b>
            <small>Two players, one device. No server or wallet needed.</small>
          </span>
        </button>
      </section>

      <section className="lobby-row">
        <div className="join-card">
          <h2>Got an invite?</h2>
          <p>Paste the link or code your opponent sent you.</p>
          <button className="secondary" onClick={() => openDialog("join")} disabled={!serverUp}>
            Join a room
          </button>
        </div>
        <div className="recent-card">
          <h2>Recent games</h2>
          {archive.length ? (
            <ul>
              {archive.slice(0, 5).map((g) => (
                <li key={g.id}>
                  <button onClick={() => openArchived(g)}>
                    <span className={"res " + (g.result === "1/2-1/2" ? "draw" : (g.result === "1-0") === (g.color !== "b") ? "win" : "loss")}>{resultLine(g.result) || "—"}</span>
                    <span>{g.mode === "bot" ? "vs " + levelInfo(normalizeLevel(g.level)).name : g.mode === "pep" ? "PEP wager" : g.mode === "online" ? "Online" : "Pass & play"}</span>
                    <small>{Math.ceil(g.moves.length / 2)} moves</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No games yet. The pond awaits.</p>
          )}
        </div>
      </section>
    </main>
  );
}

/* ------------------------------------------------------------- Setup dialogs */

function ColorPicker({ value, onChange }) {
  return (
    <div className="color-picker" role="radiogroup" aria-label="Side">
      {[["b", "Black"], ["random", "Random"], ["w", "White"]].map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          title={label}
          className={"color-btn " + v + (value === v ? " on" : "")}
          onClick={() => onChange(v)}
        >
          <i className={v === "random" ? "half" : "pc king " + (v === "w" ? "white" : "black")} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

function TimePicker({ value, onChange, allowUnlimited }) {
  return (
    <div className="tc-grid" role="radiogroup" aria-label="Time control">
      {TIME_CONTROLS.filter((t) => allowUnlimited || t[1]).map(([key, , , kind]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key} className={value === key ? "on" : ""} onClick={() => onChange(key)}>
          <b>{key === "unlimited" ? "∞" : key}</b>
          <small>{kind}</small>
        </button>
      ))}
    </div>
  );
}

function SetupDialog({ kind, rooms, close, onLocal, onRoom }) {
  const [level, setLevel] = useState(() => read("botLevel", 2));
  const [color, setColor] = useState(() => read("setupColor", "random"));
  const [tc, setTc] = useState(() => read("setupTc." + kind, kind === "bot" || kind === "local" ? "unlimited" : "5+0"));
  const [stake, setStake] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const health = rooms.health || {};
  const wallet = health.stakingAvailable === true;
  const minStake = Number(health.minStake || 1);
  const maxStake = Number(health.maxStake || 10000000);
  const stakeOk = /^\d{1,8}(\.\d{1,2})?$/.test(stake.trim()) && Number(stake) >= minStake && Number(stake) <= maxStake;
  const [, mins, inc] = tcOf(tc);
  const titles = { bot: "Play the computer", local: "Pass & play", free: "Play a fren online (free)", pep: "PEP wager match" };

  async function go() {
    setError("");
    save("setupColor", color);
    save("setupTc." + kind, tc);
    if (kind === "bot" || kind === "local") {
      save("botLevel", level);
      const c = color === "random" ? (Math.random() < 0.5 ? "w" : "b") : color;
      onLocal({ mode: kind === "bot" ? "bot" : "local", color: kind === "local" ? "w" : c, level, timeMs: mins * 60000, incrementMs: inc * 1000 });
      return;
    }
    setBusy(true);
    try {
      await onRoom({
        colorPref: color === "random" ? "random" : color === "w" ? "white" : "black",
        timeMs: mins * 60000,
        incrementMs: inc * 1000,
        ...(kind === "pep" ? { stake: stake.trim(), ...(address.trim() ? { creatorAddress: address.trim() } : {}) } : {}),
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={titles[kind]} close={close} wide={kind === "bot"}>
      {kind === "bot" && (
        <>
          <div className="level-grid" role="radiogroup" aria-label="Computer level">
            {LEVELS.map((l) => (
              <button key={l.level} type="button" role="radio" aria-checked={level === l.level} className={level === l.level ? "on" : ""} onClick={() => setLevel(l.level)}>
                <img src={asset(l.portrait)} alt="" />
                <b>{l.level}</b>
                <small>{l.name}</small>
              </button>
            ))}
          </div>
          <p className="level-note">
            <b>{levelInfo(level).name}</b> — {levelInfo(level).blurb}
            <br />
            <small>
              Stockfish with Lichess level {level} settings (skill {levelInfo(level).skill}, depth {levelInfo(level).depth}, {levelInfo(level).movetime} ms).
              Not a calibrated Elo rating.
            </small>
          </p>
        </>
      )}
      {kind === "pep" && !wallet && (
        <div className="notice">
          <b>PEP deposits are unavailable on this server.</b>
          <p>The wallet service is offline or not configured, so no deposit addresses can be created. Free online rooms still work.</p>
        </div>
      )}
      {kind === "pep" && wallet && (
        <div className="pep-setup">
          <label>
            Stake per player (PEP)
            <input
              inputMode="decimal"
              value={stake}
              onChange={(e) => setStake(e.target.value.replace(/[^\d.]/g, ""))}
              placeholder={"e.g. " + Math.max(minStake, 100)}
              aria-invalid={stake !== "" && !stakeOk}
            />
          </label>
          <small className={stake !== "" && !stakeOk ? "bad" : "muted"}>
            {fmtPep(minStake)} to {fmtPep(maxStake)} PEP, up to 2 decimal places. Winner takes {stakeOk ? fmtPep(Number(stake) * 2) + " PEP" : "both stakes"}
            {health.platformFeeBps ? " minus a " + health.platformFeeBps / 100 + "% platform fee" : ""}, minus the network fee. Draws and cancelled rooms are refunded.
          </small>
          <label>
            Your payout address <span className="muted">(optional now, required before deposits)</span>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={health.chain === "main" ? "P…" : "Pepecoin address"} spellCheck="false" autoComplete="off" />
          </label>
          <small className="muted">
            Network: {health.chain === "main" ? "Pepecoin mainnet" : health.chain} · {health.confirmations || 1} confirmation{(health.confirmations || 1) > 1 ? "s" : ""} per deposit. Escrow is custodial: the
            server’s wallet holds both stakes until the server records the result.
          </small>
        </div>
      )}
      {(kind !== "pep" || wallet) && (
        <>
          <div className="field">
            <span className="field-label">Time control</span>
            <TimePicker value={tc} onChange={setTc} allowUnlimited={kind === "bot" || kind === "local"} />
          </div>
          {kind !== "local" && (
            <div className="field">
              <span className="field-label">Your side</span>
              <ColorPicker value={color} onChange={setColor} />
            </div>
          )}
          {error && <p className="bad">{error}</p>}
          <button className="primary full" onClick={go} disabled={busy || (kind === "pep" && !stakeOk)}>
            {kind === "bot" ? "Play " + levelInfo(level).name : kind === "local" ? "Start pass & play" : kind === "free" ? "Create free room" : "Create PEP room"}
          </button>
        </>
      )}
    </Modal>
  );
}

function JoinDialog({ initial, rooms, close, onJoin, onResume }) {
  const [code, setCode] = useState(initial);
  const [preview, setPreview] = useState(null);
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useMemo(() => {
    const raw = code.trim();
    try {
      return (new URL(raw).searchParams.get("game") || raw).trim().toLowerCase();
    } catch {
      return raw.toLowerCase();
    }
  }, [code]);
  const ownSeat = rooms.session?.gameId === id;

  useEffect(() => {
    setPreview(null);
    setError("");
    if (!/^[a-z0-9]{6,64}$/.test(id) || ownSeat) return;
    let live = true;
    const t = setTimeout(() => {
      fetch((import.meta.env.VITE_MP_SERVER_URL || "") + "/api/games/" + encodeURIComponent(id))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? "Room not found." : "Game server unavailable."))))
        .then((s) => live && setPreview(s))
        .catch((e) => live && setError(e.message));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, ownSeat]);

  const full = preview && preview.players?.white && preview.players?.black;
  const stake = preview?.pep?.stake;
  async function join() {
    setBusy(true);
    setError("");
    try {
      await onJoin(id, {
        expectedStake: stake || 0,
        expectedChain: preview.pep?.chain || undefined,
        ...(stake && address.trim() ? { address: address.trim() } : {}),
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Join a room" close={close}>
      <label className="field">
        <span className="field-label">Invite link or code</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="https://…?game=abc123 or abc123" autoFocus spellCheck="false" />
      </label>
      {ownSeat && (
        <>
          <p>This is your own room.</p>
          <button className="primary full" onClick={onResume}>Return to it</button>
        </>
      )}
      {preview && !ownSeat && (
        <div className="join-preview">
          <p>
            <b>{stake ? "PEP wager: " + fmtPep(stake) + " PEP each" : "Free room"}</b>
            <br />
            {tcLabel(preview.clock?.initialMs, preview.clock?.incrementMs)} · you play {preview.creatorColor === "white" ? "Black" : "White"}
            {stake ? " · " + (preview.pep.chain === "main" ? "Pepecoin mainnet" : preview.pep.chain) : ""}
          </p>
          {full || preview.status === "ended" ? (
            <p className="bad">This room is {preview.status === "ended" ? "finished" : "full"}.</p>
          ) : (
            <>
              {stake && (
                <label className="field">
                  <span className="field-label">Your payout address (winnings and refunds go here)</span>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={preview.pep.chain === "main" ? "P…" : "Pepecoin address"} spellCheck="false" autoComplete="off" />
                </label>
              )}
              {stake && <small className="muted">You will each send {fmtPep(stake)} PEP to your own deposit address. The winner receives both stakes minus fees; draws are refunded.</small>}
              <button className="primary full" onClick={join} disabled={busy}>
                {stake ? "Join PEP wager" : "Join game"}
              </button>
            </>
          )}
        </div>
      )}
      {error && <p className="bad">{error}</p>}
    </Modal>
  );
}

/* ----------------------------------------------------------- Settings */

function SettingsDialog({ settings, setSettings, close }) {
  return (
    <Modal title="Board settings" close={close} wide>
      <div className="settings-grid">
        <div className="field">
          <span className="field-label">Board</span>
          <div className="swatches">
            {Object.entries(BOARDS).map(([key, [label, a, b]]) => (
              <button key={key} title={label} aria-label={label} aria-pressed={settings.board === key} className={settings.board === key ? "on" : ""} onClick={() => setSettings({ board: key })} style={{ "--a": a, "--b": b }}>
                <i />
                <small>{label}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">Pieces</span>
          <div className="piece-sets">
            {Object.entries(PIECE_SETS).map(([key, label]) => (
              <button key={key} title={label} aria-pressed={settings.pieces === key} className={settings.pieces === key ? "on" : ""} onClick={() => setSettings({ pieces: key })}>
                <img src={asset("/piece/" + key + "/wN.svg")} alt="" />
                <small>{label}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">Board size · {settings.zoom}%</span>
          <input type="range" min="0" max="100" value={settings.zoom} onChange={(e) => setSettings({ zoom: Number(e.target.value) })} aria-label="Board size" />
          <small className="muted">You can also drag the handle at the board’s bottom-right corner.</small>
        </div>
        <div className="field">
          <span className="field-label">Piece animation</span>
          <div className="seg">
            {ANIMATIONS.map(([ms, label]) => (
              <button key={ms} aria-pressed={settings.animation === ms} className={settings.animation === ms ? "on" : ""} onClick={() => setSettings({ animation: ms })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">Sound</span>
          <div className="seg">
            {Object.entries(SOUND_SETS).map(([key, s]) => (
              <button key={key} aria-pressed={settings.soundSet === key} className={settings.soundSet === key ? "on" : ""} onClick={() => { setSettings({ soundSet: key }); sound.configure({ set: key }); setTimeout(() => sound.play("move"), 30); }}>
                {s.label}
              </button>
            ))}
          </div>
          <input type="range" min="0" max="100" value={Math.round(settings.volume * 100)} onChange={(e) => setSettings({ volume: Number(e.target.value) / 100 })} onPointerUp={() => sound.play("move")} aria-label="Volume" />
        </div>
        <div className="field">
          <span className="field-label">Promote to queen automatically</span>
          <div className="seg">
            {[["never", "Never"], ["premove", "When premoving"], ["always", "Always"]].map(([k, label]) => (
              <button key={k} aria-pressed={settings.autoQueen === k} className={settings.autoQueen === k ? "on" : ""} onClick={() => setSettings({ autoQueen: k })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="field checks">
          <label><input type="checkbox" checked={settings.showDests} onChange={(e) => setSettings({ showDests: e.target.checked })} /> Show legal moves</label>
          <label><input type="checkbox" checked={settings.premove} onChange={(e) => setSettings({ premove: e.target.checked })} /> Premoves (play your move during the opponent’s turn)</label>
          <label><input type="checkbox" checked={settings.coordinates} onChange={(e) => setSettings({ coordinates: e.target.checked })} /> Board coordinates</label>
          <label><input type="checkbox" checked={settings.confirmResign} onChange={(e) => setSettings({ confirmResign: e.target.checked })} /> Confirm resignation and draw offers</label>
        </div>
      </div>
      <p className="muted small-print">
        Right-click a square for a circle, right-drag for an arrow. Hold Shift or Ctrl for red, Alt for blue, Shift+Alt for yellow. Left-click the board to clear.
      </p>
    </Modal>
  );
}

/* ----------------------------------------------------------- Game shell */

function useBoardResize(zoom, setZoom) {
  return useCallback(
    (e) => {
      e.preventDefault();
      const board = e.currentTarget.closest(".round__board");
      if (!board) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const startWidth = board.getBoundingClientRect().width;
      const startZoom = zoom;
      const scale = (z) => (z / 100) * 0.75 + 0.25;
      const max = startWidth / scale(startZoom);
      document.body.classList.add("resizing");
      const move = (ev) => {
        const delta = Math.max(ev.clientX - startX, ev.clientY - startY);
        const width = startWidth + delta;
        const z = Math.round(Math.max(0, Math.min(100, ((width / max - 0.25) / 0.75) * 100)));
        document.querySelector(".app").style.setProperty("--zoom", z);
        board.dataset.zoom = z;
      };
      const up = () => {
        document.body.classList.remove("resizing");
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        const z = Number(board.dataset.zoom);
        if (!Number.isNaN(z)) setZoom(z);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [zoom, setZoom],
  );
}

function useNavigationKeys(ply, total, setPly, flip) {
  useEffect(() => {
    const key = (e) => {
      if (e.target.closest?.("input,textarea,select,dialog")) return;
      if (e.key === "ArrowLeft") setPly(Math.max(0, ply - 1));
      else if (e.key === "ArrowRight") setPly(Math.min(total, ply + 1));
      else if (e.key === "ArrowUp" || e.key === "Home") setPly(0);
      else if (e.key === "ArrowDown" || e.key === "End") setPly(total);
      else if (e.key === "f") flip();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [ply, total, setPly, flip]);
}

function Shell({ settings, board, top, bottom, moves, controls, side, overlay, zoomSetter }) {
  const startResize = useBoardResize(settings.zoom, zoomSetter);
  return (
    <main className="round">
      <div className="round__app">
        <div className="round__board">
          {board}
          <div className="cg-resize" onPointerDown={startResize} title="Drag to resize the board" />
          {overlay}
        </div>
        <div className="round__table">
          {top}
          {moves}
          {controls}
          {bottom}
        </div>
      </div>
      {side && <aside className="round__side">{side}</aside>}
    </main>
  );
}

function NavButtons({ ply, total, setPly, flip, extra }) {
  return (
    <div className="rnav">
      <IconButton icon="first" label="First move" onClick={() => setPly(0)} disabled={!ply} />
      <IconButton icon="prev" label="Previous move" onClick={() => setPly(Math.max(0, ply - 1))} disabled={!ply} />
      <IconButton icon="next" label="Next move" onClick={() => setPly(Math.min(total, ply + 1))} disabled={ply >= total} />
      <IconButton icon="last" label="Last move" onClick={() => setPly(total)} disabled={ply >= total} />
      <IconButton icon="flip" label="Flip board (f)" onClick={flip} />
      {extra}
    </div>
  );
}

function Confirm({ label, onYes, onNo }) {
  return (
    <div className="confirm-row">
      <span>{label}</span>
      <button className="yes" onClick={onYes}>Yes</button>
      <button onClick={onNo}>No</button>
    </div>
  );
}

function EndCard({ title, detail, portrait, mood, children, onClose }) {
  return (
    <div className={"end-card " + mood} role="dialog" aria-label={title}>
      <button className="end-close" aria-label="Close" onClick={onClose}>×</button>
      <img src={portrait} alt="" />
      <h2>{title}</h2>
      <p>{detail}</p>
      <div className="end-actions">{children}</div>
    </div>
  );
}

function useGameSounds({ id, moves, status, result, perspective, clockMs, initialMs, running, live }) {
  const last = useRef({ id, ply: moves.length, status });
  const lowFor = useRef(null);
  useEffect(() => {
    const prev = last.current;
    last.current = { id, ply: moves.length, status };
    if (prev.id !== id) return;
    if (live && moves.length === prev.ply + 1 && sound.suppressPly !== id + ":" + moves.length) sound.move(moves[moves.length - 1]);
    if (prev.status !== "ended" && status === "ended") {
      setTimeout(() => {
        if (!result) sound.play("genericNotify");
        else if (result === "1/2-1/2") sound.play("draw");
        else if (!perspective) sound.play("genericNotify");
        else sound.play((result === "1-0") === (perspective === "w") ? "victory" : "defeat");
      }, moves.length && /#/.test(moves[moves.length - 1]?.san || "") ? 600 : 150);
    }
    if (prev.status !== "playing" && status === "playing" && prev.status) sound.play("genericNotify");
  }, [id, moves, status, result, perspective, live]);
  useEffect(() => {
    if (!initialMs || !running || !perspective) return;
    if (clockMs < emergencyMs(initialMs) && lowFor.current !== id) {
      lowFor.current = id;
      sound.play("lowTime");
    }
  }, [clockMs, initialMs, running, perspective, id]);
}

/* ----------------------------------------------------------- Local games */

function LocalGame({ game, setGame, settings, setSettings, setMessage, onRematch, onNew }) {
  const [review, setReview] = useState(null);
  const [flip, setFlip] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [hintFor, setHintFor] = useState(null); // { fen, move }
  const [now, setNow] = useState(Date.now);
  const [endDismissed, setEndDismissed] = useState(null);
  const boardRef = useRef(null);
  const ply = review === null ? game.moves.length : Math.min(review, game.moves.length);
  const live = ply === game.moves.length;
  const fen = live ? game.fen : fenAt(game.initialFen, game.moves, ply);
  const playing = game.status === "playing";
  const bot = game.mode === "bot";
  const player = bot ? game.color : game.turn;
  const orientation = bot ? (flip ? otherColor(game.color) : game.color) : flip ? otherColor(game.color) : game.color;
  // The bot is "thinking" whenever it is its turn in a live game.
  const thinking = bot && playing && game.turn !== game.color;
  const canMove = live && playing && (!bot || game.turn === game.color);
  const info = bot ? levelInfo(game.level) : null;
  const hint = hintFor && hintFor.fen === game.fen ? hintFor.move : null;
  const endKey = game.id + ":" + game.status;
  const showEnd = endDismissed !== endKey;
  const setShowEnd = (v) => setEndDismissed(v ? null : endKey);

  useEffect(() => {
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      setGame((g) => (g ? tickLocal(g, n) : g));
    }, 100);
    return () => clearInterval(t);
  }, [setGame]);

  // The bot's reply.
  useEffect(() => {
    if (!bot || !playing || game.turn === game.color) return;
    const controller = new AbortController();
    const position = game.fen;
    const started = Date.now();
    let timer;
    const apply = (move) => {
      if (!move || controller.signal.aborted) return;
      // A short, human pause so replies never feel instant (Lichess's bots
      // reply after their move time plus network latency).
      const minDelay = game.timeMs && game.timeMs <= 120000 ? 250 : 450 + Math.random() * 300;
      timer = setTimeout(() => {
        setGame((g) => (g && g.fen === position && g.id === game.id ? moveLocal(g, move, Date.now()) : g));
      }, Math.max(0, minDelay - (Date.now() - started)));
    };
    engine()
      .search({
        initialFen: game.initialFen,
        moves: game.moves.map((m) => m.from + m.to + (m.promotion || "")),
        level: game.level,
        clockLimitMs: game.timeMs,
        signal: controller.signal,
      })
      .then((r) => apply(r && uciToMove(position, r.uci)))
      .catch(() => {
        if (controller.signal.aborted) return;
        // Fallback: the built-in search, if WebAssembly is unavailable.
        const w = new FallbackBot();
        w.onmessage = (e) => {
          w.terminate();
          apply(e.data);
        };
        w.postMessage({ fen: position, level: game.level <= 2 ? "easy" : game.level <= 5 ? "medium" : "hard", previousPositions: [game.initialFen, ...game.moves.map((m) => m.after)] });
        controller.signal.addEventListener("abort", () => w.terminate());
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bot, playing, game.fen, game.turn, game.color, game.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const clock = clockAt(game, now);
  useGameSounds({
    id: game.id,
    moves: game.moves,
    status: game.status,
    result: game.result,
    perspective: bot ? game.color : null,
    clockMs: clock[player === "w" ? "whiteMs" : "blackMs"],
    initialMs: bot ? game.clock.initialMs : 0,
    running: clock.running,
    live,
  });
  const setPly = useCallback((n) => setReview(n >= game.moves.length ? null : Math.max(0, n)), [game.moves.length]);
  const flipIt = useCallback(() => setFlip((f) => !f), []);
  useNavigationKeys(ply, game.moves.length, setPly, flipIt);

  function onMove(m) {
    if (!canMove) return;
    setReview(null);
    setGame((g) => moveLocal(g, m, Date.now()));
  }
  function getHint() {
    setMessage("Thinking…");
    engine()
      .search({ initialFen: game.initialFen, moves: game.moves.map((m) => m.from + m.to + (m.promotion || "")), hint: true })
      .then((r) => {
        const m = r && uciToMove(game.fen, r.uci);
        if (m) {
          setHintFor({ fen: game.fen, move: m });
          setMessage("Hint: " + m.from + " → " + m.to);
        }
      })
      .catch(() => setMessage("The engine is unavailable for hints."));
  }
  function takeback() {
    const plies = bot ? (game.turn === game.color ? 2 : 1) : 1;
    setGame((g) => takebackLocal(g, Math.min(plies, g.moves.length), Date.now()));
    setReview(null);
  }

  const top = otherColor(orientation);
  const nameOf = (c) => (bot ? (c === game.color ? "You" : info.name + " · level " + info.level) : side(c));
  const mood = !game.result || game.result === "1/2-1/2" ? "draw" : bot ? ((game.result === "1-0") === (game.color === "w") ? "win" : "loss") : "win";
  const endTitle = game.status !== "ended" ? "" : game.result === "1/2-1/2" ? "Draw" : bot ? (mood === "win" ? "You won!" : info.name + " wins") : (game.result === "1-0" ? "White" : "Black") + " wins";

  return (
    <Shell
      settings={settings}
      zoomSetter={(z) => setSettings({ zoom: z })}
      board={
        <Board
          ref={boardRef}
          fen={fen}
          orientation={cgColor(orientation)}
          lastMove={game.moves[ply - 1]}
          playerColor={live && playing ? (bot ? cgColor(game.color) : "both") : undefined}
          canMove={canMove}
          premove={settings.premove && bot}
          showDests={settings.showDests}
          animation={settings.animation}
          coordinates={settings.coordinates}
          autoQueen={settings.autoQueen}
          hint={hint}
          onMove={onMove}
        />
      }
      overlay={
        game.status === "ended" && showEnd && live ? (
          <EndCard
            title={endTitle}
            detail={reasonLine(game)}
            mood={mood}
            portrait={asset(bot ? info.portrait : "/pond/pepecoin.png")}
            onClose={() => setShowEnd(false)}
          >
            <button className="primary" onClick={onRematch}>Rematch</button>
            <button className="secondary" onClick={onNew}>New game</button>
            <button className="secondary" onClick={() => { setShowEnd(false); setReview(0); }}>Review</button>
          </EndCard>
        ) : null
      }
      top={
        <>
          <Clock ms={clock[top === "w" ? "whiteMs" : "blackMs"]} initialMs={game.clock.initialMs} running={clock.running && clock.active === top && playing} position="top" />
          <PlayerLine position="top" color={top} fen={fen} name={nameOf(top)} portrait={bot && top !== game.color ? asset(info.portrait) : null} flag={bot && top !== game.color && thinking ? <span className="thinking">thinking…</span> : null} />
        </>
      }
      bottom={
        <>
          <PlayerLine position="bottom" color={orientation} fen={fen} name={nameOf(orientation)} portrait={bot && orientation !== game.color ? asset(info.portrait) : null} />
          <Clock ms={clock[orientation === "w" ? "whiteMs" : "blackMs"]} initialMs={game.clock.initialMs} running={clock.running && clock.active === orientation && playing} position="bottom" />
        </>
      }
      moves={
        <>
          <NavButtons ply={ply} total={game.moves.length} setPly={setPly} flip={flipIt} />
          <MoveList moves={game.moves} ply={ply} onPick={setPly} result={game.status === "ended" ? resultLine(game.result) : ""} reason={game.status === "ended" ? reasonLine(game) : ""} />
        </>
      }
      controls={
        <div className="rcontrols">
          {playing ? (
            confirm ? (
              <Confirm
                label={confirm === "resign" ? "Resign?" : "Agree a draw?"}
                onYes={() => { setGame((g) => endLocal(g, confirm, bot ? g.color : g.turn, Date.now())); setConfirm(""); }}
                onNo={() => setConfirm("")}
              />
            ) : (
              <div className="ricons">
                <button onClick={takeback} disabled={!game.moves.length || (bot && game.moves.length < (game.turn === game.color ? 2 : 1))} title="Take back">
                  <Icon name="undo" /> <span>Takeback</span>
                </button>
                {bot && (
                  <button onClick={getHint} disabled={!canMove} title="Hint">
                    <Icon name="bulb" /> <span>Hint</span>
                  </button>
                )}
                {!bot && (
                  <button onClick={() => (settings.confirmResign ? setConfirm("draw") : setGame((g) => endLocal(g, "draw", g.turn, Date.now())))} title="Draw">
                    <span className="half-icon">½</span> <span>Draw</span>
                  </button>
                )}
                <button onClick={() => (settings.confirmResign ? setConfirm("resign") : setGame((g) => endLocal(g, "resign", bot ? g.color : g.turn, Date.now())))} title="Resign">
                  <Icon name="flag" /> <span>Resign</span>
                </button>
              </div>
            )
          ) : (
            <div className="follow-up">
              <button className="primary" onClick={onRematch}>Rematch</button>
              <button className="secondary" onClick={onNew}>New game</button>
              <button className="secondary" onClick={() => download("pep-chess.pgn", asPgn({ ...game, when: Date.now() }))}>
                <Icon name="download" /> PGN
              </button>
            </div>
          )}
          {!live && <button className="back-live" onClick={() => setReview(null)}>Back to the game</button>}
        </div>
      }
      side={
        <div className="game-info">
          <div className="game-info-head">
            <img src={asset(bot ? info.portrait : "/pond/pepecoin.png")} alt="" />
            <div>
              <b>{bot ? info.name : "Pass & play"}</b>
              <small>
                {tcLabel(game.clock.initialMs, game.clock.incrementMs)} · {bot ? "Casual · Stockfish level " + info.level : "Casual · one device"}
              </small>
            </div>
          </div>
          {bot && <p className="muted">{info.blurb}</p>}
        </div>
      }
    />
  );
}

/* ----------------------------------------------------------- Online games */

function OnlineGame(props) {
  if (!props.rooms.state)
    return (
      <main className="challenge">
        <section className="challenge-card loading-card">
          <img className="spin-frog" src={asset("/pond/pepecoin.png")} alt="" />
          <p>{props.rooms.connected ? "Loading your room…" : "Connecting to the game server…"}</p>
          <button className="secondary" onClick={props.onLeave}>Back to lobby</button>
        </section>
      </main>
    );
  return <OnlineRoom {...props} />;
}

function OnlineRoom({ rooms, settings, setSettings, setMessage, copy, onLeave, onNew }) {
  const s = rooms.state;
  const seat = rooms.session.color;
  const me = seat === "black" ? "b" : "w";
  const [review, setReview] = useState(null);
  const [flip, setFlip] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [endDismissed, setEndDismissed] = useState(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, []);
  const showEnd = endDismissed !== s.gameId + ":" + s.status;
  const setShowEnd = (v) => setEndDismissed(v ? null : s.gameId + ":" + s.status);
  const moves = s?.moves || [];
  const ply = review === null ? moves.length : Math.min(review, moves.length);
  const live = ply === moves.length;
  const fen = live ? s.fen : fenAt(DEFAULT_POSITION, moves, ply);
  const playing = s.status === "playing";
  const canMove = live && playing && rooms.connected && s.turn === me;
  const orientation = flip ? otherColor(me) : me;
  const clock = { ...s.clock };
  if (clock.running && playing) {
    const key = clock.active === "w" ? "whiteMs" : "blackMs";
    clock[key] = Math.max(0, clock[key] - Math.max(0, now - (s.received || now)));
  }
  useGameSounds({
    id: s.gameId,
    moves,
    status: s.status,
    result: s.result,
    perspective: me,
    clockMs: clock[me === "w" ? "whiteMs" : "blackMs"],
    initialMs: clock.initialMs,
    running: clock.running && clock.active === me,
    live,
  });
  const setPly = useCallback((n) => setReview(n >= moves.length ? null : Math.max(0, n)), [moves.length]);
  const flipIt = useCallback(() => setFlip((f) => !f), []);
  useNavigationKeys(ply, moves.length, setPly, flipIt);

  async function act(type, body) {
    setBusy(true);
    try {
      await rooms.action(type, body);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  function onMove(m) {
    if (!canMove) return;
    // Play the user's own move sound immediately, as Lichess does, instead
    // of waiting for the server's echo.
    try {
      const c = new Chess(s.fen);
      const played = c.move(m);
      sound.move(played);
      sound.suppressPly = s.gameId + ":" + (moves.length + 1);
    } catch {
      return;
    }
    setReview(null);
    act("move", m);
  }

  const share = location.origin + location.pathname + "?game=" + encodeURIComponent(s.gameId);
  const pep = s.pep?.stake ? s.pep : null;
  const opponentConnected = s.players?.[seat === "white" ? "black" : "white"]?.connected;
  const opponentSeated = Boolean(s.players?.[seat === "white" ? "black" : "white"]);
  const top = otherColor(orientation);
  const nameOf = (c) => (c === me ? "You" : "Opponent");
  const preGame = s.status === "waiting" || s.status === "funding";
  const mood = !s.result || s.result === "1/2-1/2" ? "draw" : (s.result === "1-0") === (me === "w") ? "win" : "loss";

  if (preGame) {
    return (
      <main className="challenge">
        <section className="challenge-card">
          <div className="challenge-head">
            <img src={asset(pep ? "/pond/pepecoin.png" : "/pond/bot-medium.webp")} alt="" />
            <div>
              <h1>{pep ? "PEP wager room" : "Free online room"}</h1>
              <p>
                {tcLabel(clock.initialMs, clock.incrementMs)} · you play {seat === "white" ? "White" : "Black"} · {rooms.connected ? "connected" : "reconnecting…"}
              </p>
            </div>
          </div>
          {!opponentSeated ? (
            <div className="invite">
              <p>
                <b>Send this link to your opponent.</b> The first person to open it takes the other seat.
              </p>
              <div className="join">
                <input readOnly value={share} onFocus={(e) => e.target.select()} aria-label="Invite link" />
                <button className="primary" onClick={() => copy(share)}>Copy link</button>
              </div>
              <p className="muted">Room code: <code>{s.gameId}</code></p>
            </div>
          ) : (
            <p className="opp-status">
              <i className={"line " + (opponentConnected ? "on" : "off")} /> Opponent {opponentConnected ? "is here" : "has joined but is not connected right now"}.
              {!pep && " The game starts as soon as you are both connected."}
            </p>
          )}
          {pep && (
            <PepPanel
              pep={s.pep}
              seat={seat}
              gameStatus={s.status}
              busy={busy}
              onCopy={copy}
              onSetAddress={(address) => act("set_pep_info", { address })}
            />
          )}
          <div className="challenge-actions">
            {confirm === "abort" ? (
              <Confirm label={pep ? "Cancel the room? Eligible deposits are refunded." : "Cancel the room?"} onYes={() => { act("abort"); setConfirm(""); }} onNo={() => setConfirm("")} />
            ) : (
              <button className="secondary" onClick={() => setConfirm("abort")}>Cancel room</button>
            )}
            <button className="secondary" onClick={onLeave}>Back to lobby</button>
          </div>
        </section>
      </main>
    );
  }

  const drawOfferedToMe = s.drawOffer && s.drawOffer !== seat;
  return (
    <Shell
      settings={settings}
      zoomSetter={(z) => setSettings({ zoom: z })}
      board={
        <Board
          fen={fen}
          orientation={cgColor(orientation)}
          lastMove={moves[ply - 1]}
          playerColor={live && playing ? cgColor(me) : undefined}
          canMove={canMove}
          premove={settings.premove}
          showDests={settings.showDests}
          animation={settings.animation}
          coordinates={settings.coordinates}
          autoQueen={settings.autoQueen}
          onMove={onMove}
        />
      }
      overlay={
        s.status === "ended" && showEnd && live ? (
          <EndCard
            title={s.reason === "aborted" ? "Room closed" : mood === "draw" ? "Draw" : mood === "win" ? "You won!" : "You lost"}
            detail={reasonLine(s) + (pep ? " · " + (pep.status === "settled" ? "PEP paid out" : pep.status === "aborted" ? "PEP refunded" : "settling PEP…") : "")}
            mood={mood}
            portrait={asset(mood === "win" ? "/pond/bot-hard.webp" : mood === "loss" ? "/pond/bot-easy.webp" : "/pond/bot-medium.webp")}
            onClose={() => setShowEnd(false)}
          >
            <button className="primary" onClick={onNew}>New game</button>
            <button className="secondary" onClick={() => { setShowEnd(false); setReview(0); }}>Review</button>
          </EndCard>
        ) : null
      }
      top={
        <>
          <Clock ms={clock[top === "w" ? "whiteMs" : "blackMs"]} initialMs={clock.initialMs} running={clock.running && clock.active === top && playing} position="top" />
          <PlayerLine position="top" color={top} fen={fen} name={nameOf(top)} online={top === me ? rooms.connected : opponentConnected} />
        </>
      }
      bottom={
        <>
          <PlayerLine position="bottom" color={orientation} fen={fen} name={nameOf(orientation)} online={orientation === me ? rooms.connected : opponentConnected} />
          <Clock ms={clock[orientation === "w" ? "whiteMs" : "blackMs"]} initialMs={clock.initialMs} running={clock.running && clock.active === orientation && playing} position="bottom" />
        </>
      }
      moves={
        <>
          <NavButtons ply={ply} total={moves.length} setPly={setPly} flip={flipIt} />
          <MoveList moves={moves} ply={ply} onPick={setPly} result={s.status === "ended" ? resultLine(s.result) : ""} reason={s.status === "ended" ? reasonLine(s) : ""} />
        </>
      }
      controls={
        <div className="rcontrols">
          {playing && drawOfferedToMe && (
            <div className="draw-offer">
              <span>Your opponent offers a draw</span>
              <button className="yes" onClick={() => act("accept_draw")}>Accept</button>
              <button onClick={() => act("decline_draw")}>Decline</button>
            </div>
          )}
          {playing && !drawOfferedToMe && (confirm ? (
            <Confirm
              label={confirm === "resign" ? "Resign?" : confirm === "abort" ? "Abort the game?" : "Offer a draw?"}
              onYes={() => { act(confirm === "draw" ? "offer_draw" : confirm); setConfirm(""); }}
              onNo={() => setConfirm("")}
            />
          ) : (
            <div className="ricons">
              {!pep && moves.length < 2 && (
                <button onClick={() => setConfirm("abort")} title="Abort"><Icon name="x" /> <span>Abort</span></button>
              )}
              <button disabled={!!s.drawOffer} onClick={() => (settings.confirmResign ? setConfirm("draw") : act("offer_draw"))} title="Offer draw">
                <span className="half-icon">½</span> <span>{s.drawOffer === seat ? "Draw offered" : "Draw"}</span>
              </button>
              <button onClick={() => (settings.confirmResign ? setConfirm("resign") : act("resign"))} title="Resign">
                <Icon name="flag" /> <span>Resign</span>
              </button>
            </div>
          ))}
          {s.status === "ended" && (
            <div className="follow-up">
              <button className="primary" onClick={onNew}>New game</button>
              <button className="secondary" onClick={() => download("pep-chess-" + s.gameId + ".pgn", asPgn({ ...s, when: Date.now() }))}>
                <Icon name="download" /> PGN
              </button>
            </div>
          )}
          {!rooms.connected && <p className="reconnecting">Reconnecting to the game server…</p>}
          {!live && <button className="back-live" onClick={() => setReview(null)}>Back to the game</button>}
        </div>
      }
      side={
        <div className="game-info">
          <div className="game-info-head">
            <img src={asset(pep ? "/pond/pepecoin.png" : "/pond/bot-medium.webp")} alt="" />
            <div>
              <b>{pep ? "PEP wager · " + fmtPep(pep.stake) + " PEP each" : "Online friend game"}</b>
              <small>{tcLabel(clock.initialMs, clock.incrementMs)} · {pep ? "Pot " + fmtPep(Number(pep.stake) * 2) + " PEP" : "Free"}</small>
            </div>
          </div>
          {pep && <PepPanel pep={s.pep} seat={seat} gameStatus={s.status} result={s.result} busy={busy} onCopy={copy} onSetAddress={(address) => act("set_pep_info", { address })} />}
        </div>
      }
    />
  );
}

/* ----------------------------------------------------------- Replay */

function ReviewView({ g, settings, setSettings, onClose, onPgn }) {
  const [ply, setPlyState] = useState(g.moves.length);
  const [flip, setFlip] = useState(false);
  const orientation = flip ? otherColor(g.color || "w") : g.color || "w";
  const fen = fenAt(g.initialFen, g.moves, ply);
  const setPly = useCallback((n) => setPlyState(Math.max(0, Math.min(g.moves.length, n))), [g.moves.length]);
  const flipIt = useCallback(() => setFlip((f) => !f), []);
  useNavigationKeys(ply, g.moves.length, setPly, flipIt);
  const top = otherColor(orientation);
  return (
    <Shell
      settings={settings}
      zoomSetter={(z) => setSettings({ zoom: z })}
      board={<Board fen={fen} orientation={cgColor(orientation)} lastMove={g.moves[ply - 1]} animation={settings.animation} coordinates={settings.coordinates} />}
      top={<PlayerLine position="top" color={top} fen={fen} name={side(top)} />}
      bottom={<PlayerLine position="bottom" color={orientation} fen={fen} name={side(orientation)} />}
      moves={
        <>
          <NavButtons ply={ply} total={g.moves.length} setPly={setPly} flip={flipIt} />
          <MoveList moves={g.moves} ply={ply} onPick={setPly} result={resultLine(g.result)} reason={reasonLine(g)} />
        </>
      }
      controls={
        <div className="rcontrols">
          <div className="follow-up">
            <button className="secondary" onClick={onPgn}><Icon name="download" /> PGN</button>
            <button className="secondary" onClick={onClose}>Close</button>
          </div>
        </div>
      }
    />
  );
}
