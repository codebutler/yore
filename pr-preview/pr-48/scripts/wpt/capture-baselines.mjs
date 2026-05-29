// Capture baseline PNGs for each WPT case in `wpt.test.js`'s case
// list. Run by a developer (NOT in CI) when adding/refreshing tests:
//
//   bun scripts/wpt/capture-baselines.mjs
//
// CI never runs this — `bun test` reads the committed PNGs and
// compares them to our pipeline's rendering. The capture loop:
//
//   1. Load the WPT case file in Chromium via Playwright.
//   2. Inject a normalization stylesheet that hides instruction text
//      (`<p>`) and zeroes the body/html default margin + padding.
//      Our adapter drops <p>s and has no default margin, so the
//      browser's rendering after normalization matches what our
//      pipeline produces — making pixel-equal comparison meaningful.
//   3. Screenshot the viewport at a fixed size.
//   4. Save under baselines/<case>.png.

import { chromium } from "playwright";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CASES, VIEWPORT_W, VIEWPORT_H, WPT_DIR, BASELINE_DIR } from "./cases.js";

const NORMALIZE_CSS = `
  html, body { margin: 0; padding: 0; background: white; }
  body > p { display: none !important; }
`;

mkdirSync(BASELINE_DIR, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({
  viewport: { width: VIEWPORT_W, height: VIEWPORT_H },
  deviceScaleFactor: 1,
});

for (const caseId of CASES) {
  const src = `${WPT_DIR}/${caseId}`;
  const out = `${BASELINE_DIR}/${caseId.replace(/\//g, "__")}.png`;
  mkdirSync(dirname(out), { recursive: true });

  const page = await context.newPage();
  await page.goto(`file://${src}`, { waitUntil: "load" });
  await page.addStyleTag({ content: NORMALIZE_CSS });
  // Settle: a microtask flush + a frame.
  await page.waitForTimeout(50);
  const buf = await page.screenshot({
    clip: { x: 0, y: 0, width: VIEWPORT_W, height: VIEWPORT_H },
    omitBackground: false,
  });
  writeFileSync(out, buf);
  console.log("captured", caseId, "→", out);
  await page.close();
}

await browser.close();
