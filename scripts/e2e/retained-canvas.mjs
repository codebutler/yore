// Browser proof for the host-owned CanvasKit surface + worker Canvas families.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  await page.goto(`${base}/?user=Retained%20Canvas%20E2E&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload({ waitUntil: "domcontentloaded" });
  }
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });

  await page.goto(
    `${base}/scripts/e2e/fixtures/dom-host.html?user=RetainedCanvas&saver=0&welcome=0`,
    { waitUntil: "domcontentloaded" },
  );
  await page.waitForFunction(() => window.__fixtureDomReady === true);
  const result = await page.evaluate(async () => {
    const [{ Canvas }, { Box }, widget, modes] = await Promise.all([
      import("/sdk/gui/internal/widgets/canvas.ts"),
      import("/sdk/gui/internal/widgets/box.ts"),
      import("/sdk/gui/internal/widgets/widget.ts"),
      import("/sdk/gui/canvas-surface.ts"),
    ]);
    const { createFixtureDomEnvironment } = await import("/scripts/e2e/fixtures/dom-owner.ts");
    const target = document.createElement("div");
    document.body.append(target);
    const { createBrowserCanvasKitLoader } =
      await import("/sdk/platform/renderer/dom/canvas-presentation.ts");
    const environment = createFixtureDomEnvironment(target, createBrowserCanvasKitLoader(document));
    const canvas = modes.claimCanvasDrawing(new Canvas().backing(16, 16).w(64).h(64).pixelated());
    const root = new Box()
      .fixed()
      .top(48)
      .left(48)
      .w(96)
      .h(96)
      .p(16)
      .background(widget.backgroundColor())
      .child(canvas);
    const mount = environment.mount(root);
    await modes.canvasSurfaceReady(canvas);
    const loan = modes.canvasDrawing(canvas);
    const { Color } = await import("/sdk/std/color.ts");
    loan.paint((p) => {
      p.clear(Color.rgb(12, 34, 56));
    });
    const pixel = [...loan.readPixels(8, 8, 1, 1).data];
    const { width, height } = canvas.measureLayout();
    const box = { width, height };
    const rect = canvas.measure();

    const workerCanvas = new Canvas().w(8).h(8);
    const workerMount = environment.mount(workerCanvas);
    const transferred = modes.transferCanvasToWorker(workerCanvas, 8, 8);
    const { postCanvasToWorker } = await import("/sdk/lib/engine-worker.ts");
    const worker = new Worker(
      new URL("/scripts/e2e/fixtures/canvas-transfer-worker.mjs", location.href),
      { type: "module" },
    );
    /** @type {number[]} */
    let workerPixel;
    try {
      workerPixel = await new Promise((resolve, reject) => {
        worker.onerror = (event) => {
          reject(new Error(event.message));
        };
        worker.onmessage = (/** @type {MessageEvent<unknown>} */ event) => {
          const data = event.data;
          if (
            !data ||
            typeof data !== "object" ||
            !("pixel" in data) ||
            !Array.isArray(data.pixel) ||
            data.pixel.length !== 4 ||
            !data.pixel.every((/** @type {unknown} */ channel) => typeof channel === "number")
          ) {
            reject(new Error("Invalid worker pixel receipt"));
            return;
          }
          resolve(data.pixel);
        };
        postCanvasToWorker(worker, transferred, { type: "paint" });
      });
      modes.commitCanvasWorkerFrame(workerCanvas);
    } finally {
      worker.terminate();
    }
    workerMount.dispose();

    const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
    window.__retainedCanvasProof = { mount, root, canvas };
    return {
      pixel,
      workerPixel,
      box,
      rect,
      style: widgetKernel(canvas).snapshot().state.content.canvasSurface?.pixelated
        ? "pixelated"
        : "auto",
    };
  });

  assert.deepEqual(result.pixel, [12, 34, 56, 255]);
  assert.deepEqual(result.workerPixel, [90, 80, 70, 255]);
  assert.deepEqual(result.box, { width: 64, height: 64 });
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
  console.log("PASS retained CanvasKit surface drawing and worker transfer");
  console.log(`SHOT ${out}/pc-950-retained-imperative-canvas.png`);
} finally {
  await browser.close();
}
