// scripts/build-gecko-iso-package.mjs
// Builds the "gecko" disc package — the Gecko engine (Firefox compiled to
// WebAssembly) that sdk/lib/gecko/ (Surf's experimental engine mode, #875) loads
// via gecko.js's embedding API.
//
// The engine is produced OUT OF TREE, by codebutler/firefox-wasm:
//
//     make libxul            # debug: dist/gecko.js + dist/gecko.wasm
//     make libxul RELEASE=1  # release: dist/gecko.js + dist/gecko.wasm.zst
//
// gecko.js's bundle inlines the emscripten glue, the pthread worker, and
// gecko.data, so only two files ride the disc: the ESM bundle and the engine
// wasm (raw or zstd-compressed — whichever the build emitted).
//
//   bun scripts/build-gecko-iso-package.mjs <path-to-firefox-wasm/gecko.js/dist>
//
// Prints the size + sha256 for the sdk/system/packages/internal/registry.ts row, and writes
// disc.json onto the image so the app knows which wasm variant it got without
// probing.
import { buildIso } from "../sdk/system/files/internal/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const dist = resolve(process.argv[2] ?? "/workspace/firefox-wasm/gecko.js/dist");
const bundle = join(dist, "gecko.js");
if (!existsSync(bundle)) {
  console.error(`no gecko.js bundle at ${bundle} — build the engine first (make libxul)`);
  process.exit(1);
}

// RELEASE builds emit the zstd-compressed wasm; debug builds the raw one.
const compressed = existsSync(join(dist, "gecko.wasm.zst"));
const wasmName = compressed ? "gecko.wasm.zst" : "gecko.wasm";
const wasmPath = join(dist, wasmName);
if (!existsSync(wasmPath)) {
  console.error(`no engine wasm at ${wasmPath}`);
  process.exit(1);
}

const files = {
  [`/${wasmName}`]: readFileSync(wasmPath),
  "/gecko.js": readFileSync(bundle),
  // Which variant shipped — read by the app before constructing Gecko, so the
  // `wasm: { url, compressed }` option is right without a filesystem probe.
  "/disc.json": JSON.stringify({ wasm: wasmName, compressed }, null, 2) + "\n",
};
// gecko-assets.json carries the uncompressed wasm size the zstd loader needs
// — required for a compressed (RELEASE) build; without it the disc looks
// valid but the engine can't size its decompression buffer and fails to
// boot. Debug builds ship the raw wasm and never read this file.
const assets = join(dist, "gecko-assets.json");
if (compressed && !existsSync(assets)) {
  console.error(`compressed build (${wasmName}) but no gecko-assets.json at ${assets}`);
  process.exit(1);
}
if (existsSync(assets)) files["/gecko-assets.json"] = readFileSync(assets);

// Retain the build's exact source, toolchain, patch and binary identities for
// diagnosing an installed disc. Candidate publishing verifies this separately.
const provenance = join(dist, "gecko-provenance.json");
if (existsSync(provenance)) files["/gecko-provenance.json"] = readFileSync(provenance);

const image = buildIso({ volumeLabel: "Gecko Engine", files, joliet: true, rockRidge: true });
const out = resolve(process.argv[3] ?? "/workspace/gecko-engine.iso");
writeFileSync(out, image);

console.log("wrote", out, image.length, "bytes");
console.log("wasm  ", wasmName, compressed ? "(zstd)" : "(raw)");
console.log("sha256", await sha256Hex(image));
