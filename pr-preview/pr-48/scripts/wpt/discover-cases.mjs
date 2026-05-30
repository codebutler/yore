// One-shot case-discovery + baseline-capture + diff. Walks every
// in-scope css-* corpus under wpt-corpus/css/ (css-backgrounds,
// css-flexbox, css-grid) at depth 1 + each corpus's `reference/`. For
// every HTML/htm fixture found it:
//
//   1. Runs the adapter (skipReason check) — drops cases that use
//      features we don't paint.
//   2. Captures a baseline PNG via Playwright (Chromium + the same
//      normalize stylesheet capture-baselines.mjs uses).
//   3. Renders the same HTML through our pipeline.
//   4. Pixel-diffs.
//
// Writes:
//   - baselines/<flat-name>.png for every case that matches (cleans
//     up the PNGs of cases that didn't).
//   - cases.discovered.json — { matching: [...], skipped: [{path, reason}], mismatch: [{path, diffPx, total}] }
//
// Then suggests a cases.js update (printed to stdout).
//
// Run from the repo root:
//   bun scripts/wpt/discover-cases.mjs

import { readdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { buildBoxTree } from "./html-to-box.js";
import { renderBoxTree, diffPixels, ensureCK, ensureRenderer } from "./render-headless.js";
import { extractUrl, loadImage } from "../../js/lib/pc-ui-canvas/image-cache.js";
import { ensureCss } from "../../js/lib/pc-ui-canvas/css-parse.js";
import { VIEWPORT_W, VIEWPORT_H, WPT_DIR, BASELINE_DIR } from "./cases.js";

// Prime the wasm engines on the main thread BEFORE spawning concurrent
// workers — lightningcss (CSS parsing), CanvasKit (Skia), yoga-grid
// (layout). Concurrent first-callers racing to dynamic-import yoga
// have surfaced as `Yoga.Node is undefined` in worker renders, so we
// fully resolve the renderer singleton up front.
await Promise.all([ensureCss(), ensureCK(), ensureRenderer()]);

// --rebucket: skip Playwright capture and reuse existing baselines.
// Used after a renderer change to quickly re-classify cases between
// PASSING / KNOWN_FAILURES based on the current pipeline output.
const REBUCKET = process.argv.includes("--rebucket");

const NORMALIZE_CSS = `
  html, body { margin: 0; padding: 0; background: white; }
  body > p { display: none !important; }
`;

const TOLERANCE = 1; // per-channel delta; allow AA noise

function* walkHtml(rootDir) {
  // rootDir is wpt-corpus/css/. Each in-scope corpus is one level
  // down (css-backgrounds, css-flexbox, css-grid). README.md and any
  // unrelated entries are ignored.
  for (const corpus of readdirSync(rootDir, { withFileTypes: true })) {
    if (corpus.name.startsWith(".") || !corpus.isDirectory()) continue;
    if (!corpus.name.startsWith("css-")) continue;
    yield* walkCorpus(join(rootDir, corpus.name));
  }
}

function* walkCorpus(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      // Only recurse one level (into reference/; support/ skipped).
      if (ent.name === "reference") yield* walkCorpus(full);
      continue;
    }
    if (ent.name.endsWith(".html") || ent.name.endsWith(".htm")) {
      yield full;
    }
  }
}

function flatName(relPath) {
  return relPath.replace(/\//g, "__") + ".png";
}

function collectImageUrls(node, baseUrl, into) {
  if (!node || typeof node !== "object") return;
  const bgi = node.style?.backgroundImage;
  if (bgi) addUrlsFromImageValue(bgi, baseUrl, into);
  const bis = node.style?.borderImageSource || node.style?.borderImage?.source;
  if (bis) addUrlsFromImageValue(bis, baseUrl, into);
  if (Array.isArray(node.children)) for (const c of node.children) collectImageUrls(c, baseUrl, into);
}

function addUrlsFromImageValue(bgi, baseUrl, into) {
  if (typeof bgi === "string") {
    const raw = extractUrl(bgi);
    if (raw) { try { into.add(new URL(raw, baseUrl).href); } catch { /* skip */ } }
    return;
  }
  if (Array.isArray(bgi)) {
    for (const layer of bgi) addUrlsFromImageValue(layer, baseUrl, into);
    return;
  }
  if (bgi && typeof bgi === "object" && bgi.type === "url" && bgi.value?.url) {
    try { into.add(new URL(bgi.value.url, baseUrl).href); } catch { /* skip */ }
  }
}

const all = [...walkHtml(WPT_DIR)];
console.log(`scanning ${all.length} HTML files in ${WPT_DIR}`);

const candidates = [];
const skipped = [];
for (const abs of all) {
  const rel = abs.replace(WPT_DIR, "");
  const html = readFileSync(abs, "utf8");
  let out;
  try {
    out = buildBoxTree(html);
  } catch (e) {
    skipped.push({ path: rel, reason: `parse error: ${e.message}` });
    continue;
  }
  if (out.skipReason) {
    skipped.push({ path: rel, reason: out.skipReason });
    continue;
  }
  if (out.tree.children.length === 0) {
    skipped.push({ path: rel, reason: "no body children" });
    continue;
  }
  candidates.push(rel);
}
console.log(`adapter accepted: ${candidates.length} / ${all.length}`);
console.log(`adapter skipped:  ${skipped.length}`);

let browser = null;
let context = null;
if (!REBUCKET) {
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  context = await browser.newContext({
    viewport: { width: VIEWPORT_W, height: VIEWPORT_H },
    deviceScaleFactor: 1,
  });
} else {
  console.log("[--rebucket] reusing existing baselines, no Playwright capture");
}

const matching = [];
const mismatch = [];
const errored = [];

// Run N candidates through the pipeline concurrently. The big async
// wait is the Playwright screenshot — overlapping that across workers
// is the easy win. Render+diff is CPU-bound JS in the same event loop,
// so concurrent workers don't get real parallelism there; the bound is
// (capture I/O time × N pages in flight) ≈ (capture time per page).
// `--concurrency=N` (default 4) tunes the page parallelism. CK + Skia
// are pre-warmed in the main thread before any worker starts.
const CONCURRENCY = (() => {
  const flag = process.argv.find((a) => a.startsWith("--concurrency="));
  return flag ? Math.max(1, parseInt(flag.split("=")[1], 10) || 4) : 4;
})();
if (!REBUCKET) console.log(`[concurrency] ${CONCURRENCY} workers`);

async function processOne(rel) {
  const flat = flatName(rel);
  const baselinePath = BASELINE_DIR + flat;

  // Capture baseline (or reuse the committed one under --rebucket).
  let pngBytes;
  if (REBUCKET) {
    if (!existsSync(baselinePath)) {
      errored.push({ path: rel, stage: "rebucket-missing-baseline", err: "no committed baseline" });
      return;
    }
    pngBytes = readFileSync(baselinePath);
  } else {
    try {
      const page = await context.newPage();
      await page.goto(`file://${join(WPT_DIR, rel)}`, { waitUntil: "load" });
      await page.addStyleTag({ content: NORMALIZE_CSS });
      await page.waitForTimeout(20);
      pngBytes = await page.screenshot({
        clip: { x: 0, y: 0, width: VIEWPORT_W, height: VIEWPORT_H },
        omitBackground: false,
      });
      await page.close();
    } catch (e) {
      errored.push({ path: rel, stage: "capture", err: e.message });
      return;
    }
  }

  // Render through our pipeline.
  let ours;
  let boxTree;
  try {
    const html = readFileSync(join(WPT_DIR, rel), "utf8");
    boxTree = buildBoxTree(html);
    boxTree.viewport = { w: VIEWPORT_W, h: VIEWPORT_H };
    const baseUrl = pathToFileURL(join(WPT_DIR, rel)).href;
    const urls = new Set();
    collectImageUrls(boxTree.tree, baseUrl, urls);
    if (urls.size > 0) {
      await ensureCK();
      await Promise.allSettled([...urls].map((u) => loadImage(u)));
    }
    ours = await renderBoxTree(boxTree, { baseUrl });
  } catch (e) {
    errored.push({ path: rel, stage: "render", err: e.message });
    return;
  }

  // Decode baseline via CanvasKit (already loaded via renderBoxTree).
  const ck = globalThis.__pcuiCanvasKit;
  const img = ck.MakeImageFromEncoded(pngBytes);
  if (!img) {
    errored.push({ path: rel, stage: "decode" });
    return;
  }
  const info = {
    width: img.width(),
    height: img.height(),
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const theirs = { pixels: new Uint8Array(img.readPixels(0, 0, info)), w: img.width(), h: img.height() };
  img.delete();

  if (!REBUCKET) writeFileSync(baselinePath, pngBytes);

  const fuzzy = boxTree.fuzzy;
  const tol = fuzzy ? fuzzy.maxDelta : TOLERANCE;
  const d = diffPixels(ours, theirs, tol);
  const fuzzyEqual = fuzzy && !d.equal && d.diffPixels <= fuzzy.maxPixels;
  if (d.equal || fuzzyEqual) {
    matching.push(rel);
  } else {
    mismatch.push({
      path: rel,
      diffPx: d.diffPixels,
      total: d.totalPixels,
      pct: ((d.diffPixels / d.totalPixels) * 100).toFixed(3),
      maxDelta: d.maxDelta,
    });
  }
}

// Worker pool: pull from a shared cursor so the work redistributes
// dynamically — a worker that lands a stack of cheap cases moves on
// to the next while a sibling is still grinding through a heavy grid.
let cursor = 0;
let done = 0;
const startedAt = Date.now();
async function worker() {
  while (cursor < candidates.length) {
    const idx = cursor++;
    const rel = candidates[idx];
    await processOne(rel);
    done++;
    if (done % 10 === 0 || done === 1 || done === candidates.length) {
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(0);
      console.log(`[${done}/${candidates.length}] (${elapsed}s) ${rel}`);
    }
  }
}
await Promise.all(Array.from({ length: REBUCKET ? 1 : CONCURRENCY }, worker));

// Clean up baselines belonging to cases that no longer exist in the
// corpus. Under --rebucket we leave every baseline alone (we never
// captured fresh ones, so we can't authoritatively decide what to drop).
if (!REBUCKET) {
  const expected = new Set([...matching, ...mismatch.map((m) => m.path)].map(flatName));
  for (const f of readdirSync(BASELINE_DIR)) {
    if (!f.endsWith(".png")) continue;
    if (!expected.has(f) && existsSync(BASELINE_DIR + f)) unlinkSync(BASELINE_DIR + f);
  }
}

if (browser) await browser.close();

// Persist the raw discovery report for inspection. generate-cases.mjs
// reads this and writes scripts/wpt/cases.js — extracted so cases.js
// can be regenerated without re-running the (slow) discovery pass.
writeFileSync(
  new URL("./cases.discovered.json", import.meta.url).pathname,
  JSON.stringify({ matching, skipped, mismatch, errored }, null, 2),
);
const { writeCasesJs } = await import("./generate-cases.mjs");
writeCasesJs({ matching, skipped, mismatch, errored });

console.log(`\nresults:`);
console.log(`  PASSING:        ${matching.length}`);
console.log(`  KNOWN_FAILURES: ${mismatch.length + errored.length} (mismatch: ${mismatch.length}, errored: ${errored.length})`);
console.log(`  UNSUPPORTED:    ${skipped.length}`);
console.log(`\nfirst 5 mismatches:`);
for (const m of mismatch.slice(0, 5)) {
  console.log(`  ${m.path}  (${m.pct}% diff, maxΔ=${m.maxDelta})`);
}
console.log(`\ncases.js refreshed.`);
