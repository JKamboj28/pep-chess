// Pure helpers for the game table (no React).
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };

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

