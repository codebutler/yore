// scripts/build-omnia-images-iso-package.mjs
// Packs the fetched plate scans (data/omnia-images/) — the EB1911 encyclopedia
// plates (#291) — into a second, optional read-only disc image, "Omnia Images"
// — installed on demand via
// ensureDisc("omnia-images") (issue #291). Kept separate from the base
// "Omnia Reference" disc so the text reference stays lean (CD-sized) while the
// image-heavy plates ride their own (DVD-sized) volume.
//
// Deterministic: a clean tree produces a byte-identical .iso. Prints size +
// sha256 to paste into sdk/system/packages/internal/registry.js.
//
//   bun scripts/build-omnia-images-iso-package.mjs
//
// The image tree is produced by the paced fetch pipeline (#411:
// scripts/omnia/urllist-from-manifest.mjs → fetch-images-paced.mjs →
// fetch-missing-via-imageinfo.mjs; fetch-eb1911-images.mjs is the manual
// alternative) and is NOT committed (see .gitignore: data/omnia-images/).
// Upload the .iso to R2:
//   bunx wrangler r2 object put pc-previews/packages/omnia-images/1.iso \
//     --file data/omnia-images/_dist/omnia-images.iso \
//     --content-type application/x-iso9660-image --remote

import { z } from "zod";
import { buildIsoFromDir } from "./lib/iso-builder.ts";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  linkSync,
  copyFileSync,
  rmSync,
  statSync,
  createReadStream,
  constants as fsConstants,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Each entry is a section dir holding the section's image files (flat): the
// EB1911 plates (#291). The reader resolves a figure off "<base>/<section>/<name>"
// using the active section's key, so the dir name must match the Omnia section
// key. Anatomy (Gray's, #323) was dropped from the disc: the 1918 edition has no
// clean image source (Wikisource is ~7% transcribed; the OCR text garbles figure
// numbers), so its figures degrade to caption-only rather than ship wrong plates.
const SECTIONS = ["encyclopedia"];
const dataDir = fileURLToPath(new URL("../data/omnia-images/", import.meta.url));
const corpusDir = fileURLToPath(new URL("../data/omnia/", import.meta.url));

// Pack EXACTLY the images the articles reference — the section's _images.json
// manifest is that list. A file present on disk but absent from the manifest
// (leftover from an earlier bulk category fetch) is NOT shipped; a referenced
// file missing from disk is reported. So the disc is precisely the article set.
// The plates are laid out in a staging tree (hard links, a copy where the
// filesystem refuses) and xorriso reads them from disk: the full EB1911 set
// is several GB, and holding it in memory was OOM-killed in the 4,500 MiB
// runner container (2026-11-18). The image is the same bytes buildIso made.
const outDir = fileURLToPath(new URL("../data/omnia-images/_dist/", import.meta.url));
const stage = `${outDir}stage`;
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
let count = 0;
let missing = 0;
for (const section of SECTIONS) {
  const dir = `${dataDir}${section}`;
  const manifestPath = `${corpusDir}${section}/_images.json`;
  if (!existsSync(manifestPath)) {
    console.error(`no manifest for section "${section}" at ${manifestPath}`);
    process.exit(1);
  }
  const manifest = z
    .array(z.looseObject({ name: z.string() }))
    .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const names = [...new Set(manifest.map((e) => e.name))].sort();
  for (const name of names) {
    const path = `${dir}/${name}`;
    if (!existsSync(path)) {
      missing++;
      continue;
    }
    // A plate name from the manifest is one plain file name; anything that
    // could leave the staging tree is refused rather than written.
    if (name !== basename(name) || name === "." || name === ".." || name.includes("\0")) {
      console.error(`refusing plate name ${JSON.stringify(name)}`);
      process.exit(1);
    }
    const dest = `${stage}/${section}/${name}`;
    mkdirSync(dirname(dest), { recursive: true });
    try {
      linkSync(path, dest);
    } catch {
      copyFileSync(path, dest, fsConstants.COPYFILE_EXCL);
    }
    count++;
  }
  console.log(
    `${section}: ${String(count)} plates packed, ${String(missing)} referenced-but-absent`,
  );
}

if (count === 0) {
  console.error(
    "no images under data/omnia-images/ — run the paced fetch pipeline first (see scripts/omnia/fetch-images-paced.mjs)",
  );
  process.exit(1);
}

const out = `${outDir}omnia-images.iso`;
rmSync(out, { force: true });
buildIsoFromDir({ volumeLabel: "Omnia Images", dir: stage, out, joliet: true, rockRidge: true });
rmSync(stage, { recursive: true, force: true });
const bytes = statSync(out).size;
const hash = createHash("sha256");
for await (const chunk of createReadStream(out)) hash.update(/** @type {Buffer} */ (chunk));
const sha256 = hash.digest("hex");
writeFileSync(`${out}.json`, JSON.stringify({ bytes, sha256 }, null, 2) + "\n");
console.log(`packed ${String(count)} images`);
console.log("wrote", out, bytes, "bytes");
console.log("sha256", sha256);
