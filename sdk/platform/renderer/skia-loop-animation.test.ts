import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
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
  const surface = requireFixture(
    kit.MakeSurface(40, 40),
    "skia-loop-animation.test.ts:34: expected kit.MakeSurface(40, 40)",
  );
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
          requireFixture(
            image.readPixels(10, 10, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-loop-animation.test.ts:68: expected image.readPixels(10, 10, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
          ),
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

/** Amp's now-playing strip: an inline Text in a clipped, unwrapped box, its
 *  marquee shifting it left. The row of ink at each time. */
function marqueeRows(times: readonly number[]): string[] {
  const span = new Text("AAAA    BBBB    ")
    .style("inline")
    .inlineBlock()
    .foreground(rgbColor(0, 0, 0))
    .marquee(1600, 16);
  const host = new Box()
    .w(60)
    .h(20)
    .nowrap()
    .clip()
    .background(rgbColor(255, 255, 255))
    .child(span);
  const root = new Box().w(60).h(20).child(host);
  const surface = requireFixture(
    kit.MakeSurface(60, 20),
    "skia-loop-animation.test.ts:111: expected kit.MakeSurface(60, 20)",
  );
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
        viewportWidth: 60,
        viewportHeight: 20,
        containingWidth: 60,
        containingHeight: 20,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  const out: string[] = [];
  try {
    for (const time of times) {
      now = time;
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      const px = requireFixture(
        image.readPixels(0, 0, {
          width: 60,
          height: 20,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-loop-animation.test.ts:143: expected image.readPixels(0, 0, { width: 60, height: 20, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
      );
      let row = "";
      for (let x = 0; x < 60; x++) {
        let ink = false;
        for (let y = 0; y < 20; y++) if (px[(y * 60 + x) * 4] < 128) ink = true;
        row += ink ? "#" : ".";
      }
      out.push(row);
      image.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
  return out;
}

test("Skia scrolls a marquee: the strip moves left as time passes", () => {
  const [start, later] = marqueeRows([0, 400]);
  expect(start).toContain("#");
  expect(later).not.toBe(start);
});
