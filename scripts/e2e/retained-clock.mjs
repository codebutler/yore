// Real-paint, identity, keyboard, and visual proof for Clock's #950 migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Clock ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("clock")),
  );

  const win = page.locator('.yore-window[app="clock"]');
  const canvas = win.locator('canvas[aria-label="Analog clock face"]');
  await canvas.waitFor();
  await page.waitForTimeout(600);
  const face = await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("Clock face is not a canvas");
    const context = element.getContext("2d");
    if (!context) throw new Error("Clock face has no 2D context");
    const pixels = context.getImageData(0, 0, element.width, element.height).data;
    let painted = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index]) painted++;
    }
    return {
      backingWidth: element.width,
      backingHeight: element.height,
      cssWidth: element.offsetWidth,
      cssHeight: element.offsetHeight,
      imageRendering: getComputedStyle(element).imageRendering,
      painted,
    };
  });
  assert.deepEqual(
    { width: face.backingWidth, height: face.backingHeight },
    { width: 140, height: 140 },
  );
  assert.equal(face.cssWidth, 180);
  assert.equal(face.cssHeight, 180);
  assert.equal(face.imageRendering, "pixelated");
  assert.ok(face.painted > 500, JSON.stringify(face));

  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    (element) => {
      if (!(element instanceof HTMLCanvasElement)) throw new Error("Clock face is not a canvas");
      const context = element.getContext("2d");
      if (!context) throw new Error("Clock face has no 2D context");
      const pixels = context.getImageData(0, 0, 140, 140).data;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 200 && pixels[i + 1] > 220 && pixels[i + 2] > 240 && pixels[i + 3] > 200)
          ink++;
      }
      return ink > 100;
    },
    await canvas.elementHandle(),
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    (element) => {
      if (!(element instanceof HTMLCanvasElement)) throw new Error("Clock face is not a canvas");
      const context = element.getContext("2d");
      if (!context) throw new Error("Clock face has no 2D context");
      const pixels = context.getImageData(0, 0, 140, 140).data;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 200 && pixels[i + 1] > 220 && pixels[i + 2] > 240 && pixels[i + 3] > 200)
          ink++;
      }
      return ink === 0;
    },
    await canvas.elementHandle(),
  );
  await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("Clock face is not a canvas");
    window.__retainedClockCanvas = element;
  });
  const digital = win.getByText(/^\d{1,2}:\d{2}:\d{2} [AP]M$/);
  const beforeTime = await digital.textContent();
  await page.waitForFunction(
    ({ element, before }) => element.textContent !== before,
    { element: await digital.elementHandle(), before: beforeTime },
    { timeout: 3000 },
  );
  assert.equal(await canvas.evaluate((element) => element === window.__retainedClockCanvas), true);

  const monthTitle = win.getByText(/^[A-Z][a-z]+ 2003$/, { exact: true });
  const initialMonth = await monthTitle.textContent();
  await win.getByRole("button", { name: "Next month" }).click();
  assert.notEqual(await monthTitle.textContent(), initialMonth);
  await win.getByRole("button", { name: "Previous month" }).click();
  assert.equal(await monthTitle.textContent(), initialMonth);
  await win.locator(".yore-titlebar").click({ position: { x: 120, y: 10 } });
  await page.keyboard.press("ArrowRight");
  assert.notEqual(await monthTitle.textContent(), initialMonth);

  await win.screenshot({ path: `${out}/pc-950-retained-clock.png` });
  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Clock retained canvas paint, identity, month navigation, keyboard, and disposal",
  );
  console.log(`SHOT ${out}/pc-950-retained-clock.png`);
} finally {
  await browser.close();
}
