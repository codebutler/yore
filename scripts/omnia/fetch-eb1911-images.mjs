// Offline fetch: download the EB1911 plates referenced by the encyclopedia
// ingest from Wikimedia Commons → vendored image tree for the optional
// "Omnia Images" disc (#291).
//
// Reads data/omnia/encyclopedia/_images.json (written by ingest-eb1911.mjs:
// [{ name, file }] — `file` is the canonical Commons filename, `name` the
// filesystem-safe on-disc name the article HTML references via data-omnia-img)
// and saves each rendition under data/omnia-images/encyclopedia/<name>. The
// batched-imageinfo resolve + download loop lives in fetch-commons-images.js
// (shared with the Gray's Anatomy fetcher).
//
// This is a BUILD-TIME script — the ONLY image fetch (the app never reaches
// the network). The fetched tree is large and NOT committed; the "Rebuild
// Omnia disc" workflow runs it, packs the disc, and uploads.
//
//   bun scripts/omnia/fetch-eb1911-images.mjs            # fetch all
//   bun scripts/omnia/fetch-eb1911-images.mjs --width 1024

import { fetchCommonsImages } from "./fetch-commons-images.js";

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

await fetchCommonsImages({
  manifest: "data/omnia/encyclopedia/_images.json",
  outDir: "data/omnia-images/encyclopedia",
  label: "EB1911 plates",
  width: Number(arg("--width", "1024")),
  concurrency: Number(arg("--concurrency", "6")),
});
