// Browser proof for the shared retained toy-game Canvas in both windowed and
// body-mounted wallpaper modes.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const label = process.env.YORE_E2E_LABEL || "branch";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));
await page.addInitScript(() => {
  let state = 0x950;
  Math.random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
});

try {
  await page.goto(`${base}/?user=Retained%20Toy%20Shell&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload({ waitUntil: "domcontentloaded" });
  }
  await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 20_000 });

  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("arkanoid-app"));
  const window = page.locator('.yore-window[app="arkanoid-app"]');
  await window.waitFor({ state: "visible" });
  const windowCanvas = window.locator("canvas");
  await windowCanvas.waitFor({ state: "visible" });
  const windowGeometry = await Promise.all([window.boundingBox(), windowCanvas.boundingBox()]);
  assert.ok(windowGeometry[0] && windowGeometry[1]);
  assert.ok(windowGeometry[1].width > 500 && windowGeometry[1].height > 300);
  await window.getByText("Pause", { exact: true }).click();
  await window.getByText("Resume", { exact: true }).waitFor({ state: "visible" });
  await window.screenshot({
    path: `${out}/pc950-toy-window-${label}.png`,
    animations: "disabled",
  });
  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).killApp("arkanoid-app"));
  await window.waitFor({ state: "detached" });

  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("arkanoid"));
  const wallpaper = page.locator("#arkanoid-canvas");
  await wallpaper.waitFor({ state: "visible" });
  const wallpaperGeometry = await wallpaper.boundingBox();
  assert.deepEqual(wallpaperGeometry, { x: 0, y: 0, width: 1024, height: 768 });
  await page.waitForFunction(() => window.__kbStack?.().includes("arkanoid"));
  assert.equal(await page.evaluate(() => window.__kbStack?.()[0]), "arkanoid");
  // Let the retained canvas's initial ResizeObserver settle; game resize
  // deliberately resets the board (including pause state).
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      ),
    ),
    false,
  );
  await page.waitForTimeout(100);
  await page.screenshot({
    path: `${out}/pc950-toy-wallpaper-${label}.png`,
    animations: "disabled",
  });
  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).killApp("arkanoid"));
  await wallpaper.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      window: windowGeometry,
      wallpaper: wallpaperGeometry,
      shots: [`${out}/pc950-toy-window-${label}.png`, `${out}/pc950-toy-wallpaper-${label}.png`],
    }),
  );
  console.log("PASS retained toy shell window, input, wallpaper, and teardown");
} finally {
  await browser.close();
}
