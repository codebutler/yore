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
console.log(`packed ${count} files`);
console.log("wrote", out, image.length, "bytes");
console.log("sha256", sha256);
