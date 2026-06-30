// Offline fetch: download the Gray's Anatomy (1918) figure plates referenced by
// the anatomy ingest from Wikimedia Commons → vendored image tree for the
// optional "Omnia Images" disc (#323). The anatomy counterpart to
// fetch-eb1911-images.mjs.
//
// Reads data/omnia/anatomy/_images.json (written by ingest-gray.mjs:
// [{ name, file }] — `file` is the canonical Commons filename "Gray<N>.png",
// `name` the on-disc name the article HTML references via data-omnia-img) and
// saves each rendition under data/omnia-images/anatomy/<name>. The batched-
// imageinfo resolve + download loop lives in fetch-commons-images.js (shared
// with the EB1911 fetcher).
//
// This is a BUILD-TIME script — the ONLY image fetch (the app never reaches
// the network). The fetched tree is large and NOT committed; the "Rebuild
// Omnia disc" workflow runs it, packs the disc, and uploads.
//
//   bun scripts/omnia/fetch-gray-images.mjs            # fetch all
//   bun scripts/omnia/fetch-gray-images.mjs --width 1024

import { fetchCommonsImages } from "./fetch-commons-images.js";

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

await fetchCommonsImages({
  manifest: "data/omnia/anatomy/_images.json",
  outDir: "data/omnia-images/anatomy",
  label: "Gray's Anatomy plates",
  width: Number(arg("--width", "1024")),
  concurrency: Number(arg("--concurrency", "6")),
});
