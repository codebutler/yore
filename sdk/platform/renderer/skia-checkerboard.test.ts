import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { CHECKERBOARD_SURFACE } from "./checkerboard-surface.ts";
import { paintDeclarations } from "./dom/style-declarations.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFontAsset = required(CORE_FONT_ASSETS.ui[0], "CanvasKit checkerboard UI font");
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${uiFontAsset.path}`, import.meta.url)),
).buffer;

test("Skia paints checkerboardSurface (Quick Look's image backdrop) instead of throwing", () => {
  const size = CHECKERBOARD_SURFACE.square * 2;
  const root = new Box()
    .w(size)
    .h(size)
    .background(rgbColor(255, 255, 255))
    .checkerboardSurface();
  const surface = required(kit.MakeSurface(size, size), "CanvasKit checkerboard surface");
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    clock: { now: () => 0 },
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: size,
        viewportHeight: size,
        containingWidth: size,
        containingHeight: size,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  try {
    renderer.draw(renderer.tree(root.id));
    const image = surface.makeImageSnapshot();
    const pixel = (x: number, y: number) => {
      const pixels = required(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "CanvasKit checkerboard pixel",
      );
      return Array.from(pixels).slice(0, 3);
    };
    const s = CHECKERBOARD_SURFACE.square;
    const white = [255, 255, 255];
    const tinted = (rgb: number[]) => rgb.some((c) => c < 252) && rgb.every((c) => c > 200);
    expect(pixel(1, 1)).toEqual(white);
    expect(pixel(s + 1, s + 1)).toEqual(white);
    expect(tinted(pixel(s + 1, 1))).toBe(true);
    expect(tinted(pixel(1, s + 1))).toBe(true);
    image.delete();
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("the DOM checkerboard is whole squares, tinted at (square, 0) like Skia's", () => {
  const [[property, value]] = paintDeclarations({ texture: "checkerboard" });
  expect(property).toBe("background");
  expect(value).toContain("repeating-conic-gradient");
  expect(value).toContain(`${String(CHECKERBOARD_SURFACE.square * 2)}px`);
});
