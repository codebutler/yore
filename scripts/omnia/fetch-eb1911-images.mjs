// Offline fetch: download the EB1911 plates referenced by the encyclopedia
// ingest from Wikimedia Commons → vendored image tree for the optional
// "Omnia Images" disc (#291).
//
// Reads data/omnia/encyclopedia/_images.json (written by ingest-eb1911.mjs:
// [{ name, file }] — `file` is the canonical Commons filename, `name` the
// filesystem-safe on-disc name the article HTML references via
// data-omnia-img). For each, fetch a width-capped rendition from Commons'
// Special:FilePath and save it under data/omnia-images/encyclopedia/<name>.
//
// This is a BUILD-TIME script — the ONLY image fetch (the app never reaches
// the network). Like the dump, the fetched tree is large and NOT committed;
// the "Rebuild Omnia disc" workflow runs it, packs the disc, and uploads.
//
//   bun scripts/omnia/fetch-eb1911-images.mjs            # fetch all
//   bun scripts/omnia/fetch-eb1911-images.mjs --width 1024
//
// Already-present files are skipped, so re-runs only fill gaps. Commons 404s
// (a plate hosted only on Wikisource, or since renamed) are logged and
// skipped — the article still renders, just without that figure.

import { mkdirSync, existsSync, writeFileSync, readFileSync, statSync } from "node:fs";

const MANIFEST = "data/omnia/encyclopedia/_images.json";
const OUT_DIR = "data/omnia-images/encyclopedia";
const UA = "pc-omnia-ingest/1.0 (offline reference corpus build; +https://github.com/codebutler/pc)";

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const WIDTH = Number(arg("--width", "1024"));
const CONCURRENCY = Number(arg("--concurrency", "6"));

if (!existsSync(MANIFEST)) {
  console.error(`no ${MANIFEST} — run scripts/omnia/ingest-eb1911.mjs first`);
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
