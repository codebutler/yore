// Browser proof for the host-owned CanvasKit surface + worker Canvas families.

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
    const [{ Canvas }, { Box }, { DomWidgetRenderer }, presentation, widget, modes] =
      await Promise.all([
        import("/sdk/gui/internal/widgets/canvas.ts"),
        import("/sdk/gui/internal/widgets/box.ts"),
        import("/sdk/platform/renderer/dom/dom-renderer.ts"),
        import("/sdk/platform/renderer/canvas-presentation.ts"),
        import("/sdk/gui/internal/widgets/widget.ts"),
        import("/sdk/gui/canvas-surface.ts"),
      ]);
    const loadCanvasKit = presentation.createBrowserCanvasKitLoader(document);
    const root = new Box()
      .fixed()
      .top(48)
      .left(48)
      .w(96)
      .h(96)
      .p(16)
      .background(widget.backgroundColor())
      .child(modes.claimCanvasSkia(new Canvas().backing(16, 16).w(64).h(64).pixelated()));
    const canvas = root.childNodes[0];
    const mount = root.mount(
      new DomWidgetRenderer(undefined, undefined, undefined, loadCanvasKit),
      document.body,
    );
    await modes.canvasSurfaceReady(canvas);
    const loan = modes.canvasSkiaSurface(canvas);
    loan.surface.getCanvas().clear(loan.kit.Color(12, 34, 56, 1));
    loan.present();
    const pixel = [
      ...loan.surface.getCanvas().readPixels(8, 8, {
        width: 1,
        height: 1,
        colorType: loan.kit.ColorType.RGBA_8888,
        alphaType: loan.kit.AlphaType.Unpremul,
        colorSpace: loan.kit.ColorSpace.SRGB,
      }),
    ];
    const { width, height } = canvas.measureLayout();
    const box = { width, height };
    const rect = canvas.measure();

    const workerCanvas = new Canvas().w(8).h(8);
    const workerMount = workerCanvas.mount(new DomWidgetRenderer(), document.body);
    const transferred = modes.transferCanvasToWorker(workerCanvas, 8, 8);
    const transferredContext = transferred.getContext("2d");
    if (!transferredContext) throw new Error("worker canvas has no 2d context");
    transferredContext.fillStyle = "rgb(90, 80, 70)";
    transferredContext.fillRect(0, 0, 8, 8);
    const workerPixel = [...transferredContext.getImageData(4, 4, 1, 1).data];
    workerMount.dispose();

    window.__retainedCanvasProof = { mount, root, canvas };
    return {
      pixel,
      workerPixel,
      box,
      rect,
      style: canvas.state.content.canvasSurface?.pixelated ? "pixelated" : "auto",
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
