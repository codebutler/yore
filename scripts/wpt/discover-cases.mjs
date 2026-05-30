// One-shot case-discovery + baseline-capture + diff. For every HTML
// file under `wpt-corpus/css/css-backgrounds/` (top-level + reference/),
// it:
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
import { renderBoxTree, diffPixels, ensureCK } from "./render-headless.js";
import { extractUrl, loadImage } from "../../js/lib/pc-ui-canvas/image-cache.js";
import { ensureCss } from "../../js/lib/pc-ui-canvas/css-parse.js";
import { VIEWPORT_W, VIEWPORT_H, WPT_DIR, BASELINE_DIR } from "./cases.js";

// Both wasm engines need init before buildBoxTree (lightningcss for
// the adapter) or renderBoxTree (CanvasKit). Prime once up front.
await Promise.all([ensureCss(), ensureCK()]);

// --rebucket: skip Playwright capture and reuse existing baselines.
// Used after a renderer change to quickly re-classify cases between
// PASSING / KNOWN_FAILURES based on the current pipeline output.
const REBUCKET = process.argv.includes("--rebucket");

const NORMALIZE_CSS = `
  html, body { margin: 0; padding: 0; background: white; }
  body > p { display: none !important; }
`;

const TOLERANCE = 1; // per-channel delta; allow AA noise

function* walkHtml(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      // Only recurse one level (into reference/, support/ skipped).
      if (ent.name === "reference") yield* walkHtml(full);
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

let i = 0;
for (const rel of candidates) {
  i++;
  if (i % 10 === 0 || i === 1 || i === candidates.length) {
    console.log(`[${i}/${candidates.length}] ${rel}`);
  }

  const flat = flatName(rel);
  const baselinePath = BASELINE_DIR + flat;

  // Capture baseline (or reuse the committed one under --rebucket).
  let pngBytes;
  if (REBUCKET) {
    if (!existsSync(baselinePath)) {
      // No prior baseline → can't diff. Mark as errored; the next
      // full discovery run will (re)capture.
      errored.push({ path: rel, stage: "rebucket-missing-baseline", err: "no committed baseline" });
      continue;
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
      continue;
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
    // Synchronous paint — pre-warm any background-image URLs.
    const urls = new Set();
    collectImageUrls(boxTree.tree, baseUrl, urls);
    if (urls.size > 0) {
      await ensureCK();
      await Promise.allSettled([...urls].map((u) => loadImage(u)));
    }
    ours = await renderBoxTree(boxTree, { baseUrl });
  } catch (e) {
    errored.push({ path: rel, stage: "render", err: e.message });
    continue;
  }

  // Decode baseline via CanvasKit (already loaded via renderBoxTree).
  const ck = globalThis.__pcuiCanvasKit;
  const img = ck.MakeImageFromEncoded(pngBytes);
  if (!img) {
    errored.push({ path: rel, stage: "decode" });
    continue;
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

  // Always save the baseline so a future fix can be verified without
  // re-capturing. Under --rebucket we read from the existing baseline,
  // so the write is a no-op (skip to avoid a 209-file mtime churn).
  if (!REBUCKET) writeFileSync(baselinePath, pngBytes);

  // WPT fuzzy meta — when the test declares its own tolerance, honor
  // it instead of the global default. e.g. `<meta name="fuzzy"
  // content="maxDifference=0-1; totalPixels=0-10">` means up to 10
  // pixels may differ by up to 1 per channel.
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
// Track and fix failures: commit baselines for EVERY adapter-passing
// case (passing AND mismatching), so when a renderer fix lands the
// known-failure entry can be removed and the existing baseline is
// already there to assert against. Cases that errored mid-render get
// no baseline (we can't trust the capture either).
for (const rel of matching) {
  // already written in-loop
  void rel;
}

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
