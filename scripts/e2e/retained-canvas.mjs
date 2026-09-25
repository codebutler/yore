// Browser proof for the retained Canvas scene + renderer-private imperative
// drawing capability (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  await page.goto(`${base}/?user=Retained%20Canvas%20E2E&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload({ waitUntil: "domcontentloaded" });
  }
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });

  const result = await page.evaluate(async () => {
    const [{ Canvas }, { Box }, { DomWidgetRenderer }, widget] = await Promise.all([
      import("/sdk/gui/internal/widgets/canvas.ts"),
      import("/sdk/gui/internal/widgets/box.ts"),
      import("/sdk/platform/renderer/dom-renderer.ts"),
      import("/sdk/gui/internal/widgets/widget.ts"),
    ]);
    const root = new Box()
      .fixed()
      .top(48)
      .left(48)
      .w(96)
      .h(96)
      .p(16)
      .bg(widget.backgroundColor())
      .child(new Canvas().backing(16, 16).w(64).h(64).pixelated());
    const canvas = root.childNodes[0];
    const mount = root.mount(new DomWidgetRenderer(), document.body);
    const context = canvas.ctx();
    context.fillStyle = "rgb(12, 34, 56)";
    context.fillRect(0, 0, 16, 16);
    const pixel = [...context.getImageData(8, 8, 1, 1).data];
    const box = canvas.clientBox();
    const rect = canvas.clientRect();

    const workerCanvas = new Canvas().w(8).h(8);
    const workerMount = workerCanvas.mount(new DomWidgetRenderer(), document.body);
    const transferred = workerCanvas.transferToWorker(8, 8);
    const transferredContext = transferred.getContext("2d");
    if (!transferredContext) throw new Error("worker canvas has no 2d context");
    transferredContext.fillStyle = "rgb(90, 80, 70)";
    transferredContext.fillRect(0, 0, 8, 8);
    const workerPixel = [...transferredContext.getImageData(4, 4, 1, 1).data];
    workerMount.dispose();

    window.__retainedCanvasProof = { mount, root, canvas };
    return { pixel, workerPixel, box, rect, style: canvas.computedStyle("image-rendering") };
  });

  assert.deepEqual(result.pixel, [12, 34, 56, 255]);
  assert.deepEqual(result.workerPixel, [90, 80, 70, 255]);
  assert.deepEqual(result.box, { width: 64, height: 64, dpr: 1 });
  assert.equal(result.rect.width, 64);
  assert.equal(result.rect.height, 64);
  assert.equal(result.style, "pixelated");
  await page
    .locator("canvas")
    .last()
    .screenshot({
      path: `${out}/pc-950-retained-imperative-canvas.png`,
    });
  assert.deepEqual(errors, []);
  console.log("PASS retained Canvas imperative drawing and worker transfer");
  console.log(`SHOT ${out}/pc-950-retained-imperative-canvas.png`);
} finally {
  await browser.close();
}
