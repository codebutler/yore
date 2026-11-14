import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import {
  radialGradientCases,
  radialGradientFixture,
} from "../../gui/internal/fixtures/radial-gradient.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("radial circle and translucent ellipse paint the shared reference pixels", () => {
  for (const entry of radialGradientCases) {
    const root = radialGradientFixture(entry);
    const surface = requireFixture(
      kit.MakeSurface(80, 40),
      "skia-radial-gradient.test.ts:19: expected kit.MakeSurface(80, 40)",
    );
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 80,
          viewportHeight: 40,
          containingWidth: 80,
          containingHeight: 40,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    try {
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      try {
        for (const sample of entry.samples) {
          const actual = requireFixture(
            image.readPixels(sample.x, sample.y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-radial-gradient.test.ts:46: expected image.readPixels(sample.x, sample.y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Col",
          );
          sample.color.forEach((value, i) => {
            expect(Math.abs(actual[i] - value)).toBeLessThanOrEqual(1);
          });
          expect(actual[3]).toBe(255);
        }
      } finally {
        image.delete();
      }
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  }
});
