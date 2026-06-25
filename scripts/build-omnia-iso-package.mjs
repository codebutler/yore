// scripts/build-omnia-iso-package.mjs
// Packs the vendored Omnia corpus (encyclopedia / dictionary / thesaurus /
// quotations JSON shards) into a single read-only disc image, "Omnia
// Reference" — the on-demand package the app installs via ensureDisc("omnia")
// (issue #288). Deterministic: a clean tree produces a byte-identical .iso.
// Prints size + sha256 to paste into js/packages/registry.js.
//
//   bun scripts/build-omnia-iso-package.mjs
//
// The .iso is large (~250 MB) and is NOT committed (see .gitignore:
// data/omnia/_dist/). Upload it to R2 so the registry URL resolves:
//   bunx wrangler r2 object put pc-previews/packages/omnia/1.iso \
//     --file data/omnia/_dist/omnia.iso \
//     --content-type application/x-iso9660-image --remote
// Verify: curl -I https://pc-previews.eric-c6b.workers.dev/packages/omnia/1.iso

import { buildIso } from "../js/vfs/iso-builder.js";
import { sha256Hex } from "../js/packages/verify.js";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SECTIONS = ["encyclopedia", "dictionary", "thesaurus", "quotations", "nations", "anatomy"];
const dataDir = fileURLToPath(new URL("../data/omnia/", import.meta.url));

// Build the files map in sorted order (determinism): /<section>/<file>.
const files = {};
let count = 0;
for (const section of SECTIONS) {
  const dir = `${dataDir}${section}`;
  const names = readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort();
  for (const name of names) {
    files[`/${section}/${name}`] = new Uint8Array(readFileSync(`${dir}/${name}`));
    count++;
  }
}

// World Nations media (#291): flag SVGs (vendored under _sources/flags/) and
// locator-map GIFs (fetched to nations-maps/, gitignored) ride the main disc at
// /nations-media/{flags,maps}/<fips>.{svg,gif}. The reader resolves each
// profile's <img data-omnia-nation> off the mounted volume. Both dirs are
// optional — a disc built without the maps just ships flags.
let media = 0;
for (const [kind, srcDir, ext] of [
  ["flags", `${dataDir}_sources/flags`, ".svg"],
  ["maps", `${dataDir}nations-maps`, ".gif"],
]) {
  let names;
  try {
    names = readdirSync(srcDir)
      .filter((n) => n.endsWith(ext))
      .sort();
  } catch {
    continue; // dir absent (e.g. maps not fetched) — skip
  }
  for (const name of names) {
    files[`/nations-media/${kind}/${name}`] = new Uint8Array(readFileSync(`${srcDir}/${name}`));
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
// Sidecar with the values the registry/CI need (bytes + digest).
writeFileSync(`${out}.json`, JSON.stringify({ bytes: image.length, sha256 }, null, 2) + "\n");
console.log(`packed ${count} files + ${media} nation media`);
console.log("wrote", out, image.length, "bytes");
console.log("sha256", sha256);
