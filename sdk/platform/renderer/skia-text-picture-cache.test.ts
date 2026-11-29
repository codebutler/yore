import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, SkiaTree } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { TextRasterRequest } from "./skia-text-raster-thread.ts";
import type { MeasureWorkerInit } from "./skia-measure-thread.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

test.skipIf(!("invalidate" in SkiaTree.prototype))(
  "a completed text tile invalidates its owning window picture after layout has settled",
  async () => {
    const requests: TextRasterRequest[] = [];
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      onerror: null,
      onmessageerror: null,
      postMessage(value: TextRasterRequest | MeasureWorkerInit) {
        if (value.type !== "init") requests.push(value);
      },
      terminate() {},
    };
    const unbind = bindModuleWorkerFactory(() => worker as unknown as Worker);
    const surface = requireFixture(
      kit.MakeSurface(400, 240),
      "skia-text-picture-cache.test.ts:35: expected kit.MakeSurface(400, 240)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face });
    const renderer = new SkiaWidgetRenderer();
    const root = new Window({ frame: { name: "Async tiles", width: 240, height: 180 } });
    root.child(new Box().text("long text ".repeat(8000)));
    let invalidations = 0;
    const target = {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: true,
      invalidate: () => invalidations++,
      environment: {
        typography: { family: "ui" as const, size: 14 },
        metrics: {
          viewportWidth: 400,
          viewportHeight: 240,
          containingWidth: 400,
          containingHeight: 240,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    };
    const mounted = root.mount(renderer, target);
    const tree = renderer.tree(root.frameId());
    root.reveal(false);
    let walks = 0;
    const paint = tree.painter.paint.bind(tree.painter);
    tree.painter.paint = (...args) => {
      walks++;
      paint(...args);
    };
    const draw = () => {
      tree.flush();
      renderer.draw(tree);
      return surface.getCanvas().readPixels(0, 0, {
        width: 400,
        height: 240,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
    };
    const metrics = {
      width: 200,
      height: 3000,
      baseline: 12,
      minContentWidth: 10,
      maxContentWidth: 600000,
      lines: 200,
    };
    try {
      draw();
      await Bun.sleep(0);
      // Settle exact measurement before testing the paint-only notification:
      // otherwise its layout revision could hide a missing picture invalidation.
      const measure = requireFixture(
        requests.find((r) => r.type === "measure"),
        'skia-text-picture-cache.test.ts:95: expected requests.find((r) => r.type === "measure")',
      );
      expect(measure).toBeDefined();
      requiredFixtureProperty(worker, "onmessage", "Missing test capability: onmessage").onmessage({
        data: { id: measure.id, result: metrics },
      });
      await Bun.sleep(0);
      const blank = draw();
      const settled = walks;
      expect(draw()).toEqual(blank);
      expect(walks).toBe(settled);
      const raster = requireFixture(
        requests.find((r) => r.type === "raster"),
        'skia-text-picture-cache.test.ts:103: expected requests.find((r) => r.type === "raster")',
      );
      expect(raster).toBeDefined();
      const pixels = new Uint8Array(512 * 512 * 4);
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = 255;
        pixels[i + 3] = 255;
      }
      const notifications = invalidations;
      requiredFixtureProperty(worker, "onmessage", "Missing test capability: onmessage").onmessage({
        data: {
          id: raster.id,
          result: { pixels, width: 512, height: 512, metrics, icons: [], glyphs: [] },
        },
      });
      await Bun.sleep(0);
      expect(invalidations).toBeGreaterThan(notifications);
      expect(draw()).not.toEqual(blank);
      expect(walks).toBe(settled + 1);
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
      await unbind();
    }
  },
);
