// Offline fetch: download the Gray's Anatomy (1918) figure plates referenced by
// the anatomy ingest from Wikimedia Commons → vendored image tree for the
// optional "Omnia Images" disc (#323). The anatomy counterpart to
// fetch-eb1911-images.mjs.
//
// Reads data/omnia/anatomy/_images.json (written by ingest-gray.mjs:
// [{ name, file }] — `file` is the canonical Commons filename "Gray<N>.png",
// `name` the on-disc name the article HTML references via data-omnia-img). For
// each, fetch a width-capped rendition from Commons' Special:FilePath and save
// it under data/omnia-images/anatomy/<name>.
//
// This is a BUILD-TIME script — the ONLY image fetch (the app never reaches
// the network). Like the dump, the fetched tree is large and NOT committed;
// the "Rebuild Omnia disc" workflow runs it, packs the disc, and uploads.
//
//   bun scripts/omnia/fetch-gray-images.mjs            # fetch all
//   bun scripts/omnia/fetch-gray-images.mjs --width 1024
//
// Already-present files are skipped, so re-runs only fill gaps. Commons 404s (a
// figure number with no scan on Commons, or one since renamed) are logged and
// skipped — the article still renders, just without that plate.

import { mkdirSync, existsSync, writeFileSync, readFileSync, statSync } from "node:fs";

const MANIFEST = "data/omnia/anatomy/_images.json";
const OUT_DIR = "data/omnia-images/anatomy";
const UA =
  "pc-omnia-ingest/1.0 (offline reference corpus build; +https://github.com/codebutler/pc)";

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const WIDTH = Number(arg("--width", "1024"));
const CONCURRENCY = Number(arg("--concurrency", "6"));

if (!existsSync(MANIFEST)) {
  console.error(`no ${MANIFEST} — run scripts/omnia/ingest-gray.mjs first`);
  process.exit(1);
}
mkdirSync(OUT_DIR, { recursive: true });

/** @type {{name: string, file: string}[]} */
const refs = JSON.parse(readFileSync(MANIFEST, "utf8"));

// Commons resizes most raster formats on the fly via Special:FilePath?width=.
// SVG/GIF are served as-is (the width param is ignored for those) — fine.
function sourceUrl(file) {
  const enc = encodeURIComponent(file);
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${enc}?width=${WIDTH}`;
}

async function fetchOne(ref) {
  const dest = `${OUT_DIR}/${ref.name}`;
  if (existsSync(dest) && statSync(dest).size > 0) return { name: ref.name, status: "skip" };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(sourceUrl(ref.file), { headers: { "User-Agent": UA } });
      if (res.status === 404) return { name: ref.name, status: "missing" };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      writeFileSync(dest, buf);
      return { name: ref.name, status: "ok", bytes: buf.length };
    } catch (e) {
      if (attempt === 2) return { name: ref.name, status: "error", error: String(e) };
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return { name: ref.name, status: "error" };
}

// Bounded-concurrency pool.
let idx = 0;
const counts = { ok: 0, skip: 0, missing: 0, error: 0 };
let totalBytes = 0;
async function worker() {
  while (idx < refs.length) {
    const ref = refs[idx++];
    const r = await fetchOne(ref);
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    if (r.bytes) totalBytes += r.bytes;
    if (r.status === "error") console.error(`  ✗ ${r.name}: ${r.error}`);
    if ((counts.ok + counts.skip + counts.missing + counts.error) % 100 === 0) {
      process.stdout.write(
        `\r${counts.ok} ok, ${counts.skip} cached, ${counts.missing} missing, ${counts.error} err …`,
      );
    }
  }
}

console.log(`fetching ${refs.length} plates → ${OUT_DIR} (width ${WIDTH})`);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

writeFileSync(
  `${OUT_DIR}/_manifest.json`,
  JSON.stringify({ count: refs.length, fetched: counts, totalBytes }, null, 2) + "\n",
);
console.log(
  `\ndone: ${counts.ok} fetched, ${counts.skip} cached, ${counts.missing} missing, ` +
    `${counts.error} errors, ${(totalBytes / 1e6).toFixed(1)} MB`,
);
