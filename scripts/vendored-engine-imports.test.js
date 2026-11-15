// The vendored linux-wasm engine's module graph must be COMPLETE: every
// relative import inside vendor/linux-wasm/runtime/ must resolve to a vendored
// file. The ABI-10 sync shipped a kernel-worker.js importing ./asyncify.js and
// ./softmmu-pass.js that nix-wasm's sync-to-pc.sh never copied (hardcoded cp
// list) — the kernel worker 404'd its graph and died with a detail-less
// worker.onerror before ANY code ran (pc#455). The sync script now self-checks
// (nix-wasm#136), but this test makes pc CI refuse a broken vendor tree
// regardless of how it got here (partial commit, hand edit, older sync script).
import { test, expect } from "bun:test";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, normalize } from "node:path";

// Lives in scripts/ (outside jsconfig's checked js/** tree) because it imports
// node built-ins, which the browser-typed checkJs env has no types for. bun
// test discovers *.test.js repo-wide, so CI still runs it. URL.pathname is
// POSIX-only — fine, this runs under bun on Linux CI.
const ROOT = normalize(join(new URL("../vendor/linux-wasm/runtime", import.meta.url).pathname));

// The engine is TypeScript (nix-wasm#255); abi.js stays JavaScript.
/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (name.endsWith(".js") || name.endsWith(".ts")) out.push(p);
  }
  return out;
}

test("every relative import in the vendored engine resolves to a vendored file", () => {
  const files = sourceFiles(ROOT);
  expect(files.length).toBeGreaterThan(10); // the engine is ~25 modules; a near-empty dir is its own failure
  const missing = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/^import[^"']*["'](\.[^"']+)["']/gm)) {
      const target = normalize(join(dirname(f), m[1]));
      if (!existsSync(target)) missing.push(`${f.slice(ROOT.length + 1)} imports ${String(m[1])}`);
    }
  }
  expect(missing).toEqual([]);
});
