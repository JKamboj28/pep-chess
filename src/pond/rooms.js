import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { read, save } from "./util.js";
const base = (import.meta.env.VITE_MP_SERVER_URL || "").replace(/\/$/, "");
async function request(path, options = {}) {
  const r = await fetch(base + path, {
    ...options,
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw Object.assign(Error(j?.error || "Game server unavailable."), {status:r.status});
  return j;
}
export function useRooms() {
  const [health, setHealth] = useState(()=>location.protocol==="file:"||window.POND_OFFLINE?{}:null),
    [session, setSession] = useState(() => read("seat", null)),
    [state, setState] = useState(null),
    [error, setError] = useState(""),
    [connected, setConnected] = useState(false);
  const socket = useRef(null);
  useEffect(() => {
    if (location.protocol === "file:" || window.POND_OFFLINE) return;
    let live = true;
    let timer;
    const refresh = () => request("/health").then(value => {
      if(live) setHealth(old => JSON.stringify(old) === JSON.stringify(value) ? old : value);
    }).catch(() => {
      if(live) setHealth(old => old && Object.keys(old).length === 0 ? old : {});
    }).finally(() => {if(live) timer=setTimeout(refresh,30000)});
    refresh();
    return () => {live=false;clearTimeout(timer)};
  }, []);
  const apply = useCallback(
    (st) =>
      setState((prev) =>
        prev &&
        prev.gameId === st.gameId &&
        ((prev.revision ?? 0) > (st.revision ?? 0) ||
          ((prev.revision ?? 0) === (st.revision ?? 0) &&
            (prev.serverNow ?? 0) > (st.serverNow ?? 0)))
          ? prev
          : { ...st, received: Date.now() },
      ),
    [],
  );
  useEffect(() => {
    if (!health?.multiplayer || !session) return;
    let live = true,
      timer;
    const { gameId, token } = session;
    const path = "/api/games/" + encodeURIComponent(gameId);
    if (health.transport === "polling") {
      const poll = async () => {
        try {
          const s = await request(path, {
            headers: { Authorization: "Bearer " + token },
          });
          if (live) {
            apply(s);
            setConnected(true);
            setError("");
          }
        } catch (e) {
          if (live) {
            setConnected(false);
            setError(e.message);
            if([401,403,404].includes(e.status)){save("seat",null);setSession(null);setState(null);return}
          }
        }
        if (live) timer = setTimeout(poll, 1200);
      };
      poll();
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }
    const s = io(base || location.origin);
    socket.current = s;
    s.on("connect", () => s.emit("join_game", { gameId, token }));
    s.on("joined", (v) => {
      setConnected(true);
      setError("");
      apply(v.state);
    });
    s.on("state", apply);
    s.on("disconnect", () => setConnected(false));
    s.on("connect_error", () => {
      setConnected(false);
      setError("Connection lost. Reconnecting…");
    });
    s.on("error_msg", (e) => {setError(e.error);if(/room not found|game not found|valid seat token is required/i.test(e.error)){save("seat",null);setSession(null);setState(null)}});
    return () => {
      socket.current = null;
      s.disconnect();
    };
  }, [session, health, apply]);
  async function enter(body, id) {
    setError("");
    const signature = JSON.stringify([id || "",body]);
    const pending = read("admission", null);
    const requestId = pending?.signature === signature ? pending.key : crypto.randomUUID?.();
    if(requestId) save("admission",{signature,key:requestId});
    const v = await request(
      id ? "/api/games/" + encodeURIComponent(id) + "/join" : "/api/games",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          ...(requestId ? {"X-Request-Id":requestId}: {}),
        },
      },
    );
    const next = { gameId: v.gameId, token: v.token, color: v.color };
    save("seat", next);
    save("admission",null);
    setSession(next);
    apply(v.state);
  }
  async function action(type, body = {}) {
    setError("");
    if (!connected) throw Error("Waiting for the game server.");
    if (health.transport === "polling") {
      const s = await request(
        "/api/games/" + encodeURIComponent(session.gameId) + "/actions",
        {
          method: "POST",
          headers: { Authorization: "Bearer " + session.token },
          body: JSON.stringify({ type, ...body, revision: state.revision }),
        },
      );
      apply(s);
    } else
      socket.current.emit(type, {
        ...body,
        gameId: session.gameId,
        token: session.token,
        revision:state.revision,
      });
  }
  function forget() {
    save("seat", null);
    setSession(null);
    setState(null);
    setConnected(false);
    setError("");
  }
  return {
    health,
    session,
    state,
    error,
    connected,
    enter,
    action,
    forget,

  };
}
