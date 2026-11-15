// Offline fetch: download the EB1911 plates referenced by the encyclopedia
// ingest from Wikimedia Commons → vendored image tree for the optional
// "Omnia Images" disc (#291).
//
// Reads data/omnia/encyclopedia/_images.json (written by ingest-eb1911.mjs:
// [{ name, file }] — `file` is the canonical Commons filename, `name` the
// filesystem-safe on-disc name the article HTML references via data-omnia-img)
// and saves each rendition under data/omnia-images/encyclopedia/<name>. The
// batched-imageinfo resolve + download loop lives in fetch-commons-images.js.
//
// This is a BUILD-TIME script (the app never reaches the network). The fetched
// tree is large and NOT committed. NOTE: the "Rebuild Omnia disc" workflow no
// longer runs this — its concurrency-3 crawl trips upload.wikimedia.org's
// per-second throttle on the full-res originals (#411); CI uses the paced
// pipeline instead (urllist-from-manifest.mjs → fetch-images-paced.mjs →
// fetch-missing-via-imageinfo.mjs). This stays as a manual/local alternative.
//
//   bun scripts/omnia/fetch-eb1911-images.mjs            # fetch all (originals)
//   bun scripts/omnia/fetch-eb1911-images.mjs --width 1024   # downscaled (unused)

import { fetchCommonsImages } from "./fetch-commons-images.js";

/** @param {string} flag @param {string} dflt */
function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

await fetchCommonsImages({
  manifest: "data/omnia/encyclopedia/_images.json",
  outDir: "data/omnia-images/encyclopedia",
  label: "EB1911 plates",
  width: Number(arg("--width", "0")), // 0 = full-resolution originals (never downscale)
  concurrency: Number(arg("--concurrency", "3")),
});
