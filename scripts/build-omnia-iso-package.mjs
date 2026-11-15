// scripts/build-omnia-iso-package.mjs
// Packs the vendored Omnia corpus (encyclopedia / dictionary / thesaurus /
// quotations JSON shards) into a single read-only disc image, "Omnia
// Reference" — the on-demand package the app installs via ensureDisc("omnia")
// (issue #288). Deterministic: a clean tree produces a byte-identical .iso.
// Prints size + sha256 to paste into sdk/system/packages/internal/registry.js.
//
//   bun scripts/build-omnia-iso-package.mjs
//
// The .iso is large (~250 MB) and is NOT committed (see .gitignore:
// data/omnia/_dist/). Upload it to R2 so the registry URL resolves:
//   bunx wrangler r2 object put pc-previews/packages/omnia/1.iso \
//     --file data/omnia/_dist/omnia.iso \
//     --content-type application/x-iso9660-image --remote
// Verify: curl -I https://pc-previews.eric-c6b.workers.dev/packages/omnia/1.iso

import { buildIso } from "./lib/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const SECTIONS = [
  "encyclopedia",
  "dictionary",
  "thesaurus",
  "quotations",
  "nations",
  "cookbook",
  "chronicle",
];
const dataDir = fileURLToPath(new URL("../data/omnia/", import.meta.url));

// Build the files map in sorted order (determinism): /<section>/<…>/<file>.
// Recurses subdirectories so the encyclopedia's full-text index (issue #287,
// encyclopedia/fts/*.json) ships alongside the article shards.
/** @type {Record<string,Uint8Array>} */
const files = {};
let count = 0;
let rawJsonBytes = 0; // uncompressed shard total (before, #297)
let gzJsonBytes = 0; // gzipped shard total (after, #297)
/** @param {string} absDir @param {string} relBase */
function addDir(absDir, relBase) {
  for (const ent of readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel = `${relBase}/${ent.name}`;
    if (ent.isDirectory()) {
      addDir(`${absDir}/${ent.name}`, rel);
    } else if (ent.name.endsWith(".json")) {
      // Gzip the text shards on the disc (issue #297): the app's fetchJson
      // chokepoint sniffs the gzip magic and inflates transparently. gzipSync
      // is deterministic (mtime/name omitted from the header) so the build stays
      // byte-reproducible. Media (svg/gif) is added below uncompressed — it's
      // already compressed and the reader streams it raw via readURL.
      const raw = readFileSync(`${absDir}/${ent.name}`);
      const gz = gzipSync(raw, { level: 9 });
      files[rel] = new Uint8Array(gz);
      rawJsonBytes += raw.length;
      gzJsonBytes += gz.length;
      count++;
    }
  }
}
for (const section of SECTIONS) {
  addDir(`${dataDir}${section}`, `/${section}`);
}

// World Nations media (#291): flag SVGs and locator-map GIFs (both fetched at
// build time to gitignored dirs) ride the main disc at
// /nations-media/{flags,maps}/<fips>.{svg,gif}. The reader resolves each
// profile's <img data-omnia-nation> off the mounted volume. Both dirs are
// optional — a disc built without one just omits it.
let media = 0;
for (const [kind, srcDir, ext] of [
  ["flags", `${dataDir}nations-flags`, ".svg"],
  ["maps", `${dataDir}nations-maps`, ".gif"],
]) {
  let names;
  try {
    names = readdirSync(srcDir)
      .filter(/** @param {string} n */ (n) => n.endsWith(ext))
      .sort();
  } catch {
    continue; // dir absent (e.g. maps not fetched) — skip
  }
  for (const name of names) {
    files[`/nations-media/${String(kind)}/${name}`] = new Uint8Array(
      readFileSync(`${String(srcDir)}/${name}`),
    );
    media++;
  }
}

const image = buildIso({
  volumeLabel: "Omnia Reference",
  files,
  joliet: true,
  rockRidge: true,
});

const outDir = fileURLToPath(new URL("../data/omnia/_dist/", import.meta.url));
mkdirSync(outDir, { recursive: true });
const out = `${outDir}omnia.iso`;
writeFileSync(out, image);
const sha256 = await sha256Hex(image);
// Sidecar with the values the registry/CI need (bytes + digest), plus the
// shard compression totals (#297) so the workflow summary can report
// before/after.
const ratio = gzJsonBytes ? rawJsonBytes / gzJsonBytes : 1;
writeFileSync(
  `${out}.json`,
  JSON.stringify(
    { bytes: image.length, sha256, jsonRaw: rawJsonBytes, jsonGz: gzJsonBytes },
    null,
    2,
  ) + "\n",
);
console.log(`packed ${String(count)} files + ${String(media)} nation media`);
console.log(
  `json shards: ${String(rawJsonBytes)} → ${String(gzJsonBytes)} bytes gzipped (${ratio.toFixed(1)}× smaller)`,
);
console.log("wrote", out, image.length, "bytes");
console.log("sha256", sha256);
