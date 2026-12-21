// Reproduce the importable Gecko wrapper and its matching prebuilt engine.
// Generic module support lives in codebutler/firefox-wasm, not local patches.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import { writeDisc } from "../../scripts/lib/write-disc.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const wrapperRef = "fecb0c99c1b02b16c9a8c4f5573cc4134c9bab6e";
const release = "surf-gecko-candidate-fecb0c9";
const archiveHash = "6435b2f835748529d179bfab894070f739ea4f62ae20240480694e46fa374ddd";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const scratch = mkdtempSync(join(tmpdir(), "yore-gecko-module-"));
const checkout = process.argv[2] || join(scratch, "source");
const archive = process.argv[3] || join(scratch, "engine.tar.gz");
if (!process.argv[2]) {
  execFileSync("git", ["clone", "--filter=blob:none", "--sparse", "https://github.com/codebutler/firefox-wasm", checkout]);
  execFileSync("git", ["fetch", "origin", wrapperRef], { cwd: checkout });
  execFileSync("git", ["checkout", wrapperRef], { cwd: checkout });
  execFileSync("git", ["sparse-checkout", "set", "gecko.js", "demo"], { cwd: checkout });
}
if (!process.argv[3]) {
  const response = await fetch(`https://github.com/codebutler/firefox-wasm/releases/download/${release}/gecko.js-v0.0.9.tar.gz`);
  if (!response.ok) throw new Error(`Gecko release: ${response.status}`);
  writeFileSync(archive, new Uint8Array(await response.arrayBuffer()));
}
if (hash(readFileSync(archive)) !== archiveHash) throw new Error("Gecko archive digest mismatch");
execFileSync("tar", ["-xzf", archive, "-C", scratch]);
const dist = join(scratch, "gecko.js/dist");
const source = readFileSync(join(dist, "gecko.js"), "utf8");
const sourceMap = JSON.parse(readFileSync(join(dist, "gecko.js.map"), "utf8"));
// The published unminified bundle records its asset/source input verbatim.
// Recover that pinned build input, then run the fork's maintained converter.
function literal(name) {
  const start = source.indexOf(`const ${name} = `);
  if (start < 0) throw new Error(`Missing Gecko release asset ${name}`);
  const rest = source.slice(start + `const ${name} = `.length);
  if (rest[0] !== '"') throw new Error(`Invalid Gecko release asset ${name}`);
  for (let end = 1; end < rest.length; end++) {
    if (rest[end] === "\\") end++;
    else if (rest[end] === '"') return JSON.parse(rest.slice(0, end + 1));
  }
  throw new Error(`Unterminated Gecko release asset ${name}`);
}
const pkg = join(checkout, "gecko.js");
mkdirSync(join(pkg, "wasm"), { recursive: true });
mkdirSync(join(pkg, "dist"), { recursive: true });
copyFileSync(join(dist, "gecko-engine.mjs"), join(pkg, "wasm/gecko-engine.mjs"));
copyFileSync(join(dist, "gecko-pthread.mjs"), join(pkg, "dist/gecko-pthread.mjs"));
const data = Buffer.from(literal("gecko_datainline_namespaceObject").split(",")[1], "base64");
const assetIndex = sourceMap.sources.findIndex((name) => name.endsWith("gecko-assets.json"));
if (assetIndex < 0) throw new Error("Missing Gecko engine sizes");
const sizesSource = sourceMap.sourcesContent[assetIndex];
// rspack's JSON module uses mangled property names in its source map. Read
// the size used by the published decoder and restore its source-level name.
const sizes = JSON.parse(sizesSource.slice(sizesSource.indexOf("{")));
const sizeKey = source.match(/decoder\.decode\(zst, gecko_assets_namespaceObject\.(\w+)\)/)?.[1];
if (!sizeKey || !Number.isSafeInteger(sizes[sizeKey])) throw new Error("Missing Gecko wasm size");
writeFileSync(join(pkg, "wasm/gecko-assets.json"), JSON.stringify({ wasmSize: sizes[sizeKey] }));
// Bun migrates the pinned pnpm workspace lock, including exact transitive
// versions. Install at the workspace root rather than resolving its ranges
// again from the nested library package.
execFileSync("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: checkout, stdio: "inherit" });

const build = await Bun.build({
  entrypoints: [join(pkg, "js/index.ts")], target: "browser", format: "esm",
  minify: { whitespace: true, identifiers: false, syntax: false },
  plugins: [{ name: "external-engine-data", setup(build) {
    build.onResolve({ filter: /gecko\.data\.zst\?inline$/ }, () => ({ path: "data", namespace: "engine-data" }));
    build.onLoad({ filter: /.*/, namespace: "engine-data" }, () => ({
      contents: 'export default undefined;', loader: "js",
    }));
  }}],
});
if (!build.success) throw new AggregateError(build.logs, "Gecko wrapper build failed");
writeFileSync(join(here, "gecko.mjs"), await build.outputs[0].text());
copyFileSync(join(pkg, "wasm/gecko-engine.mjs"), join(here, "gecko-engine.mjs"));
copyFileSync(join(pkg, "dist/gecko-pthread.mjs"), join(here, "gecko-pthread.mjs"));
writeDisc(process.argv[4] || join(scratch, "gecko-runtime.iso"), "GECKO", {
  "gecko.wasm.zst": readFileSync(join(dist, "gecko.wasm.zst")),
  "gecko.data.zst": data,
});
copyFileSync(join(checkout, "LICENSE"), join(here, "LICENSE"));
copyFileSync(join(pkg, "node_modules/@mercuryworkshop/wisp-js/LICENSE"), join(here, "LICENSE.wisp-js"));
copyFileSync(join(pkg, "node_modules/zstddec/LICENSE"), join(here, "LICENSE.zstddec"));
const names = ["gecko.mjs", "gecko-engine.mjs", "gecko-pthread.mjs",
  "LICENSE", "LICENSE.wisp-js", "LICENSE.zstddec"];
writeFileSync(join(here, "manifest.json"), JSON.stringify({ wrapperRef, release, archiveHash,
  sha256: Object.fromEntries(names.map((name) => [name, hash(readFileSync(join(here, name)))])),
}, null, 2) + "\n");
console.log(`Generated Gecko modules and matching binaries in ${here}`);
