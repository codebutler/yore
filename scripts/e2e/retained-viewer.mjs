// Viewer retained-surface runtime and visual regression proof. Run the same
// script against the branch and a fresh main worktree, then compare PNGs.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const consoleErrors = [];
const consoleWarnings = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
  if (message.type() === "warning") consoleWarnings.push(message.text());
});

try {
  const user = `Retained Viewer ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  try {
    await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 20_000 });
  } catch (error) {
    throw new Error(
      `${String(error)}\npage errors:\n${errors.join("\n")}\nconsole errors:\n${consoleErrors.join("\n")}\nconsole warnings:\n${consoleWarnings.join("\n")}`,
    );
  }
  await page.evaluate(async () => {
    const { loadAppModule } = await import("/sdk/system/apps.ts");
    const viewer = await loadAppModule("viewer");
    await viewer.show("/Home/Documents/Welcome to Viewer.pdf");
  });

  const viewer = page.locator('.yore-window[app="viewer"]');
  const pageCanvas = viewer.locator('[data-state="rendered"] > canvas').first();
  try {
    await viewer.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () =>
        document.querySelector('.yore-window[app="viewer"]')?.getAttribute("label") ===
        "Welcome to Viewer.pdf",
      null,
      { timeout: 20_000 },
    );
    await pageCanvas.waitFor({ timeout: 20_000 });
  } catch (error) {
    throw new Error(
      `${String(error)}\npage errors:\n${errors.join("\n")}\nconsole errors:\n${consoleErrors.join("\n")}\nconsole warnings:\n${consoleWarnings.join("\n")}`,
    );
  }
  await page.waitForTimeout(800);

  const contentMetrics = await viewer.evaluate((windowElement) => {
    const inspection = window.__pcE2E;
    const root = inspection?.root(windowElement);
    if (!root || !inspection) throw new Error("Window inspection root is unavailable");
    const thumbnails = [...root.querySelectorAll("button")].filter((button) =>
      button.querySelector("canvas"),
    );
    // The toolbar is the window's slot now: its Show Panel command button
    // (the list-box glyph) sits directly in the slot's Toolbar.
    const toolbarButton = root.querySelector("button .px-list-box")?.closest("button");
    const toolbar = toolbarButton?.parentElement;
    /** @param {Element|null|undefined} element */
    const rect = (element) => (element ? inspection.box(element.getBoundingClientRect()) : null);
    return {
      window: rect(windowElement),
      toolbar: rect(toolbar),
      thumbnailCount: thumbnails.length,
      thumbnail: rect(thumbnails[0]),
      title: windowElement.getAttribute("label"),
      pageTotal: [...root.querySelectorAll("div")]
        .map((element) => element.textContent)
        .find((text) => /^of \d+$/.test(text || "")),
    };
  });
  const metrics = { ...contentMetrics, firstCanvas: await pageCanvas.boundingBox() };

  console.log(JSON.stringify(metrics));
  assert.equal(metrics.title, "Welcome to Viewer.pdf");
  assert.ok(
    metrics.firstCanvas && metrics.firstCanvas.width > 100,
    "first PDF page should be painted",
  );
  assert.ok(metrics.thumbnailCount > 0, "thumbnail rail should be painted");
  assert.ok(
    metrics.toolbar && metrics.toolbar.height > 20,
    "Viewer toolbar should have visible controls",
  );

  await viewer.screenshot({ path: `${out}/pc-950-retained-viewer.png` });

  await viewer.locator("button:has(.px-list-box)").click();
  await page.waitForTimeout(200);
  const canvasAfterCollapse = await pageCanvas.boundingBox();
  assert.ok(canvasAfterCollapse, "PDF page geometry should remain available after collapse");
  assert.ok(
    canvasAfterCollapse.x < metrics.firstCanvas.x,
    "collapsed rail should move the page into the released space",
  );
  await viewer.locator("button:has(.px-list-box)").click();
  await viewer.locator("button:has(.px-chevron-down)").click();
  await page.waitForTimeout(300);

  assert.deepEqual(errors, []);
  console.log("PASS retained Viewer PDF rendering, thumbnails, controls, and lifecycle");
} finally {
  await browser.close();
}
