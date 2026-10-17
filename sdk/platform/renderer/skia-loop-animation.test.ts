import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

/** A black box on white, its paint looping; its centre pixel at each time. */
function frames(animate: (box: Box) => Box, times: readonly number[]): number[][] {
  const box = animate(
    new Box()
      .w(20)
      .h(20)
      .background(rgbColor(0, 0, 0)),
  );
  const root = new Box()
    .w(40)
    .h(40)
    .background(rgbColor(255, 255, 255))
    .child(box);
  const surface = kit.MakeSurface(40, 40)!;
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  let now = 0;
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    clock: { now: () => now },
    reducedMotion: false,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 40,
        viewportHeight: 40,
        containingWidth: 40,
        containingHeight: 40,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  const out: number[][] = [];
  try {
    for (const time of times) {
      now = time;
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      out.push(
        Array.from(
          image.readPixels(10, 10, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
        ).slice(0, 3),
      );
      image.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
  return out;
}

test("Skia paints a pulse from the shared frames: dimmest at the start, full mid-period", () => {
  const [start, middle] = frames((box) => box.pulse(1000), [0, 500]);
  // 0.85 opacity over white: 255 × 0.15 ≈ 38; full opacity: black.
  expect(start[0]).toBeGreaterThan(30);
  expect(start[0]).toBeLessThan(45);
  expect(middle[0]).toBeLessThan(3);
});
