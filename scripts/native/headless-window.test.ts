import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import type { SkiaApi } from "../../sdk/platform/renderer/skia-api.ts";
import { createHeadlessWindow } from "./headless-window.ts";

const kit = (await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
})) as unknown as SkiaApi;

/** One frame: acquire, draw nothing, present, release. Returns its age. */
function frame(window: ReturnType<typeof createHeadlessWindow>) {
  const acquired = window.acquireFrame(window.poll().geometry);
  try {
    acquired.present();
    return acquired.bufferAge;
  } finally {
    acquired.release();
  }
}

// Review Focus 4: the recording cursor overlay paints into the retained
// raster outside the renderer's damage (wlroots' software cursor), so no
// frame drawn with it installed, or right after, may be partial.
test("headless with an overlay reports age 0", () => {
  const window = createHeadlessWindow(kit, 200, 120);
  try {
    expect(frame(window)).toBe(0); // a new raster
    expect(frame(window)).toBe(1);
    window.setOverlay((canvas) => {
      canvas.clear(kit.Color(255, 0, 0));
    });
    expect(frame(window)).toBe(0);
    expect(frame(window)).toBe(0);
    window.setOverlay(null);
    // The raster still holds the overlay's last paint.
    expect(frame(window)).toBe(0);
    expect(frame(window)).toBe(1);
    // A new size is a new raster.
    window.resize(240, 120);
    expect(frame(window)).toBe(0);
    expect(frame(window)).toBe(1);
  } finally {
    window.dispose();
  }
});
