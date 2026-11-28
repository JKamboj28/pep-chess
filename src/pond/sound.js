// Board sounds, played through Web Audio like Lichess does: buffers are
// decoded once, the context is "primed" by the first user gesture, and every
// move plays "move" or "capture", followed by "check" or "checkmate".
import { asset } from "./util.js";

export const SOUND_SETS = {
  pond: { label: "Pond (wood)", dir: "pond" },
  sfx: { label: "Lichess SFX", dir: "sfx" },
  silent: { label: "Silent", dir: null },
};

// Sets that lack a cue fall back to the closest one.
const FALLBACK = {
  sfx: { castles: "move", promote: "move", checkmate: "check", error: "pond:error", confirmation: "genericNotify" },
};

const fileName = (name) => name[0].toUpperCase() + name.slice(1) + ".wav";

class BoardSound {
  constructor() {
    this.set = "pond";
    this.volume = 0.7;
    this.ctx = null;
    this.gain = null;
    this.buffers = new Map();
    this.loading = new Map();
    this.last = new Map();
    this.prime = this.prime.bind(this);
    if (typeof window !== "undefined") {
      for (const e of ["pointerdown", "keydown", "touchend", "mousedown"])
        window.addEventListener(e, this.prime, { capture: true, passive: true });
    }
  }

  context() {
    if (this.ctx) return this.ctx;
    const Ctx = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
    if (!Ctx) return null;
    try {
      this.ctx = new Ctx({ latencyHint: "interactive" });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  prime() {
    const ctx = this.context();
    if (ctx?.state === "suspended") ctx.resume().catch(() => {});
    this.preload();
  }

  configure({ set, volume }) {
    if (set && SOUND_SETS[set]) this.set = set;
    if (typeof volume === "number") {
      this.volume = Math.max(0, Math.min(1, volume));
      if (this.gain) this.gain.gain.value = this.volume;
    }
  }

  resolve(name) {
    let set = this.set;
    let cue = name;
    const alias = FALLBACK[set]?.[cue];
    if (alias) {
      if (alias.includes(":")) [set, cue] = alias.split(":");
      else cue = alias;
    }
    const dir = SOUND_SETS[set]?.dir;
    return dir ? asset("/sound/" + dir + "/" + fileName(cue)) : null;
  }

  async load(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    if (this.loading.has(url)) return this.loading.get(url);
    const ctx = this.context();
    if (!ctx) return null;
    const job = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(url))))
      .then((data) => new Promise((ok, fail) => ctx.decodeAudioData(data, ok, fail)))
      .then((buffer) => {
        this.buffers.set(url, buffer);
        return buffer;
      })
      .catch(() => null)
      .finally(() => this.loading.delete(url));
    this.loading.set(url, job);
    return job;
  }

  preload() {
    for (const n of ["move", "capture", "check", "checkmate", "castles", "genericNotify"]) {
      const url = this.resolve(n);
      if (url) this.load(url);
    }
  }

  async play(name, volume = 1) {
    if (this.set === "silent" || this.volume === 0) return;
    // Throttle identical cues (Lichess uses 100 ms) so bursts of state
    // updates never stack the same sound.
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - (this.last.get(name) || -1e9) < 100) return;
    this.last.set(name, now);
    if (typeof window !== "undefined") window.__pondSounds?.push(name);
    const url = this.resolve(name);
    const ctx = this.context();
    if (!url || !ctx) return;
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    const buffer = await this.load(url);
    if (!buffer || ctx.state !== "running") return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const g = ctx.createGain();
    g.gain.value = volume;
    source.connect(g);
    g.connect(this.gain);
    source.onended = () => {
      source.disconnect();
      g.disconnect();
    };
    source.start(0);
    if (typeof window !== "undefined") window.__pondSoundsPlayed?.push(name);
  }

  // A move as chess.js describes it ({san, flags, captured, promotion}).
  move(m) {
    if (!m) return;
    const san = m.san || "";
    const flags = m.flags || "";
    if (san.includes("x") || m.captured) this.play("capture");
    else if (flags.includes("k") || flags.includes("q") || san.startsWith("O-O")) this.play("castles");
    else if (m.promotion) this.play("promote");
    else this.play("move");
    if (san.includes("#")) this.play("checkmate");
    else if (san.includes("+")) this.play("check");
  }
}

export const sound = new BoardSound();
if (typeof window !== "undefined" && window.__pondSoundLog) {
  window.__pondSounds = [];
  window.__pondSoundsPlayed = [];
}
