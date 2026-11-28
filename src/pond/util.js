export function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem("pond.v1." + key)) ?? fallback;
  } catch {
    return fallback;
  }
}
export function save(key, value) {
  try {
    localStorage.setItem("pond.v1." + key, JSON.stringify(value));
  } catch {
    /* Private browsing can disable storage. */
  }
}
export const asset = (p) => window.POND_ASSETS?.[p] || p;
export const side = (c) => (c === "w" ? "White" : "Black");
export const fmt = (ms) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
};
export function download(name, content) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], { type: "application/x-chess-pgn" }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
export function fmtPep(value) {
  const n = Number(value || 0);
  return n.toLocaleString("en-NZ", { maximumFractionDigits: 8 });
}
