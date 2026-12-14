import { required as requireFixture } from "../../std/testing/required.ts";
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

test("a linear gradient blends premultiplied, as CSS does", () => {
  // Transparent blue into opaque white, over white: CSS stays white midway;
  // unpremultiplied interpolation would tint the middle blue.
  const root = new Box()
    .w(100)
    .h(10)
    .background(rgbColor(255, 255, 255))
    .linearGradient(90, [
      { color: rgbColor(0, 0, 255).withOpacity(0), position: 0 },
      { color: rgbColor(255, 255, 255), position: 100 },
    ]);
  const surface = requireFixture(
    kit.MakeSurface(100, 10),
    "skia-gradient-premul.test.ts:31: expected kit.MakeSurface(100, 10)",
  );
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
        viewportWidth: 100,
        viewportHeight: 10,
        containingWidth: 100,
        containingHeight: 10,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  try {
    renderer.draw(renderer.tree(root.id));
    const image = surface.makeImageSnapshot();
    const [r, g, b] = Array.from(
      requireFixture(
        image.readPixels(50, 5, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-gradient-premul.test.ts:60: expected image.readPixels(50, 5, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,",
      ),
    );
    image.delete();
    expect([r, g, b].every((channel) => channel > 245)).toBe(true);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("rounded linear and radial gradient fills antialias their corners", () => {
  const renderRounded = (kind: "linear" | "radial") => {
    const card = new Box()
      .w(64)
      .h(64)
      .rounded(16)
      .background(rgbColor(255, 255, 255));
    if (kind === "linear") {
      card.linearGradient(135, [
        { color: rgbColor(0, 0, 0), position: 0 },
        { color: rgbColor(0, 0, 0), position: 100 },
      ]);
    } else {
      card.radialGradient("circle", 50, 50, [
        { color: rgbColor(0, 0, 0), position: 0 },
        { color: rgbColor(0, 0, 0), position: 100 },
      ]);
    }
    const root = new Box()
      .w(80)
      .h(80)
      .p(8)
      .background(rgbColor(255, 255, 255))
      .child(card);
    const surface = requireFixture(kit.MakeSurface(80, 80), "expected 80x80 surface");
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
          viewportWidth: 80,
          viewportHeight: 80,
          containingWidth: 80,
          containingHeight: 80,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    } as never);
    try {
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      // Inspect the 16x16 top-left corner arc of the card (card starts at 8, 8).
      const pixels = Array.from(
        requireFixture(
          image.readPixels(8, 8, {
            width: 16,
            height: 16,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "expected corner pixels",
        ),
      );
      image.delete();
      let intermediate = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i] ?? 0;
        if (r > 10 && r < 245) intermediate++;
      }
      return intermediate;
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  };
  // An antialiased 16px corner arc blends intermediate gray coverage pixels;
  // an unantialiased gradient produces binary 0/255 stepped edges.
  expect(renderRounded("linear")).toBeGreaterThanOrEqual(8);
  expect(renderRounded("radial")).toBeGreaterThanOrEqual(8);
});
