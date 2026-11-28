// Copies the single-threaded Stockfish WASM build into public/engine so it is
// served next to the app (it needs no cross-origin isolation headers).
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve("stockfish/package.json")), "bin");
const out = join(root, "public", "engine");
mkdirSync(out, { recursive: true });
for (const f of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
  const src = join(bin, f);
  if (!existsSync(src)) throw new Error("Missing " + src + " — run npm ci");
  copyFileSync(src, join(out, f));
}
copyFileSync(join(dirname(bin), "Copying.txt"), join(out, "COPYING.txt"));
console.log("Stockfish copied to public/engine");
