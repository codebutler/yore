// The browser's CanvasKit is built with Skia's SVG module and a font-metrics
// binding (vendor/canvaskit/patches/svg.patch), the same surface the native
// host has, so Page's clipart, FancyText and inline objects lay out and draw
// under ?renderer=skia in a browser too.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import type { SkiaApi } from "./skia-api.ts";

const kit: SkiaApi = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const asset = (path: string) =>
  new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));

test("CanvasKit parses an SVG document and draws it into a box", () => {
  const fonts = kit.TypefaceFontProvider.Make();
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10" viewBox="0 0 20 10"><rect width="20" height="10" fill="#f00"/></svg>',
  );
  const document = kit.MakeSVG!(fonts, svg)!;
  const surface = kit.MakeSurface(40, 20)!;
  try {
    expect(document.width).toBe(20);
    expect(document.height).toBe(10);
    const canvas = surface.getCanvas();
    canvas.clear(kit.WHITE);
    document.render(canvas, 0, 0, 40, 20);
    surface.flush();
    const image = surface.makeImageSnapshot();
    const [r, g, b] = Array.from(
      image.readPixels(30, 15, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })!,
    );
    image.delete();
    // Scaled into the 40×20 box, the red rect covers it.
    expect([r, g, b]).toEqual([255, 0, 0]);
    expect(kit.MakeSVG!(fonts, new TextEncoder().encode("not svg"))).toBeNull();
  } finally {
    document.delete();
    surface.dispose();
    fonts.delete();
  }
});

test("CanvasKit reports a registered family's metrics, and null for an unknown one", () => {
  const fonts = kit.TypefaceFontProvider.Make();
  try {
    fonts.registerFont(asset(CORE_FONT_ASSETS.ui[0].path), "ui");
    const metrics = kit.fontMetrics!(fonts, "ui", 20, 400, kit.FontSlant.Upright)!;
    expect(metrics.ascent).toBeGreaterThan(0);
    expect(metrics.descent).toBeGreaterThan(0);
    expect(metrics.xHeight).toBeGreaterThan(0);
    expect(kit.fontMetrics!(fonts, "no such family", 20, 400, kit.FontSlant.Upright)).toBeNull();
  } finally {
    fonts.delete();
  }
});
