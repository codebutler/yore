// @ts-nocheck
// WPT baseline-diff tests. For each entry in `cases.js`:
//   1. Read the WPT HTML from the submodule (wpt-corpus/).
//   2. Render via our bun-side pipeline (canvaskit-wasm CPU surface).
//   3. Decode the committed baseline PNG via CanvasKit.
//   4. Pixel-diff. Pass if (almost) identical.
//
// The baselines were captured offline via Playwright + the normalizing
// stylesheet in `capture-baselines.mjs` — that step is NOT part of
// `bun test` so CI doesn't need a browser.
//
// Adding a case: extend `cases.js`, re-run capture-baselines.mjs,
// commit the new PNG.

import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { buildBoxTree } from "./html-to-box.js";
import { renderBoxTree, diffPixels } from "./render-headless.js";
import { CASES, VIEWPORT_W, VIEWPORT_H, WPT_DIR, BASELINE_DIR } from "./cases.js";

// Decode a PNG (Uint8Array bytes) into the same RGBA8888 row-major
// pixel buffer our renderer produces, so diffPixels can do byte-equal
// comparison. Uses CanvasKit's image decoder — we already pull it in
// for rendering.
async function decodePng(bytes) {
  // Lazy-import after the renderer initializes CanvasKit + injects it
  // onto globalThis. Importing canvaskit-wasm at module top would race
  // the renderer's setup.
  await renderBoxTree({ tree: { children: [] }, viewport: { w: 1, h: 1 } });
  const ck = globalThis.__pcuiCanvasKit;
  const img = ck.MakeImageFromEncoded(bytes);
  if (!img) throw new Error("baseline png failed to decode");
  const w = img.width();
  const h = img.height();
  const info = {
    width: w,
    height: h,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const pixels = new Uint8Array(img.readPixels(0, 0, info));
  img.delete();
  return { pixels, w, h };
}

for (const caseId of CASES) {
  test(`WPT ${caseId} matches baseline`, async () => {
    const html = readFileSync(WPT_DIR + caseId, "utf8");
    const out = buildBoxTree(html);
    if (out.skipReason) {
      // Surface skips loudly — capturing a baseline for a case our
      // pipeline can't render is wasted bytes.
      throw new Error(`case ${caseId} skipped: ${out.skipReason}`);
    }
    // Force the viewport size we captured at.
    out.viewport = { w: VIEWPORT_W, h: VIEWPORT_H };
    const ours = await renderBoxTree(out);

    const baselinePath = BASELINE_DIR + caseId.replace(/\//g, "__") + ".png";
    const baselineBytes = readFileSync(baselinePath);
    const theirs = await decodePng(baselineBytes);

    const d = diffPixels(ours, theirs, 1); // 1-step tolerance for AA noise
    if (!d.equal) {
      // Small failure ratio is fine to surface; large means real divergence.
      const pct = ((d.diffPixels / d.totalPixels) * 100).toFixed(3);
      throw new Error(
        `${d.diffPixels}/${d.totalPixels} pixels differ (${pct}%), maxΔ=${d.maxDelta}`,
      );
    }
    expect(d.equal).toBe(true);
  });
}
