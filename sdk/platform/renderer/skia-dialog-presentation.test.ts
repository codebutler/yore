import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Window, Text } from "../../gui/toolkit.ts";
import { CORE_FONT_FACES, CORE_FONT_ASSETS, type LoadedCoreFonts } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import type { SkiaApi } from "./skia-api.ts";

// Component realization evidence only: native modal/window-system admission is
// the next epic milestone and is deliberately not bypassed in production.
test.skipIf(!process.env.YORE_SKIA_FFI_LIBRARY)(
  "shared mobile dialog chrome renders and retires on actual native Skia",
  async () => {
    const { createNativeSkia } = await import("../native/skia/ffi.ts");
    const native = createNativeSkia(
      requireFixture(
        process.env.YORE_SKIA_FFI_LIBRARY,
        "skia-dialog-presentation.test.ts:18: expected process.env.YORE_SKIA_FFI_LIBRARY",
      ),
    );
    const browser = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const fonts: LoadedCoreFonts = {
      faces: Object.fromEntries(
        Object.values(CORE_FONT_FACES).map((face) => [
          face.id,
          new Uint8Array(readFileSync(new URL(`../../../${face.path}`, import.meta.url))).buffer,
        ]),
      ),
      stacks: Object.fromEntries(
        Object.entries(CORE_FONT_ASSETS).map(([role, faces]) => [
          role,
          faces.map((face) => face.id),
        ]),
      ),
    };
    const render = (kit: SkiaApi, mobile: boolean) => {
      const surface = requireFixture(
        kit.MakeSurface(320, 480),
        "skia-dialog-presentation.test.ts:38: expected kit.MakeSurface(320, 480)",
      );
      const text = new SkiaText(kit, fonts);
      const renderer = new SkiaWidgetRenderer();
      const root = new Window({
        frame: {
          name: "Dialog",
          dialog: "alert",
          mobile,
          noMinimize: true,
          noMaximize: true,
          noResize: true,
        },
      }).child(new Text("Shared message").p(12));
      const mounted = root.mount(renderer, {
        kit,
        surface,
        text,
        scale: 1,
        palette: themePalette("light"),
        reducedMotion: true,
        environment: {
          typography: { family: "ui", size: 14 },
          metrics: {
            viewportWidth: 320,
            viewportHeight: 480,
            containingWidth: 320,
            containingHeight: 480,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
          },
        },
      });
      const tree = renderer.tree(root.frameId());
      try {
        root.reveal(false);
        surface.getCanvas().clear(kit.TRANSPARENT);
        renderer.draw(tree);
        const rect = tree.rect(root.frameId());
        const pixels = surface.getCanvas().readPixels(0, 0, {
          width: 320,
          height: 480,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        });
        expect(pixels).not.toBeNull();
        expect(
          requireFixture(pixels, "skia-dialog-presentation.test.ts:85: expected pixels").some(
            (value) => value !== 0,
          ),
        ).toBe(true);
        return { rect, pixels };
      } finally {
        mounted.dispose();
        root.dispose();
        text.dispose();
        surface.dispose();
      }
    };
    try {
      const actual = render(native.kit, true),
        reference = render(browser, true);
      expect(actual.rect).toEqual(reference.rect);
      expect(actual.pixels).toEqual(reference.pixels);
      expect(native.resources).toBe(0);
    } finally {
      native.dispose();
    }
  },
);
