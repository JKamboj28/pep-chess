import { useEffect, useState } from "react";
import { read, save } from "./util.js";

// Defaults follow Lichess: Normal animation (250 ms), legal-move dots on,
// premoves on, auto-queen only when premoving, coordinates inside the board.
export const DEFAULTS = {
  board: "pond",
  pieces: "cburnett",
  zoom: 85,
  animation: 250,
  soundSet: "pond",
  volume: 0.7,
  showDests: true,
  premove: true,
  autoQueen: "premove",
  coordinates: true,
  confirmResign: true,
};

export const ANIMATIONS = [
  [0, "None"],
  [120, "Fast"],
  [250, "Normal"],
  [500, "Slow"],
];

function load() {
  const stored = read("settings", null);
  const s = { ...DEFAULTS, ...(stored && typeof stored === "object" ? stored : {}) };
  if (!stored) {
    // Carry over choices from the previous build.
    const legacyMotion = { off: 0, quick: 120, smooth: 250, slow: 500 }[read("motion", "")];
    if (legacyMotion !== undefined) s.animation = legacyMotion;
    const legacyPalette = read("palette", null);
    if (legacyPalette && legacyPalette !== "classic") s.board = legacyPalette;
    if (legacyPalette === "classic") s.board = "brown";
    if (read("boardSound", true) === false) s.soundSet = "silent";
    const legacyPremove = read("premove", null);
    if (typeof legacyPremove === "boolean") s.premove = legacyPremove;
    const legacyTargets = read("targets", null);
    if (typeof legacyTargets === "boolean") s.showDests = legacyTargets;
    const size = read("boardSize", null);
    if (size) s.zoom = { compact: 60, large: 85, xl: 100 }[size] ?? 85;
  }
  if (![0, 120, 250, 500].includes(s.animation)) s.animation = 250;
  s.zoom = Math.max(0, Math.min(100, Number(s.zoom) || 85));
  return s;
}

export function useSettings() {
  const [settings, setSettings] = useState(load);
  useEffect(() => save("settings", settings), [settings]);
  const update = (patch) => setSettings((s) => ({ ...s, ...patch }));
  return [settings, update];
}
