import { required as requireFixture } from "../../std/testing/required.ts";
// The typed paint recipes (widget-defaults.ts) on real CanvasKit: each one
// paints its look, not a plain box. The same fixture renders in the browser
// for the DOM comparison. YORE_RECIPE_PNG=<path> writes the frame out.

import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import {
  PAINT_RECIPES_SIZE,
  paintRecipesFixture,
} from "../../gui/internal/fixtures/paint-recipes.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { spinMatrix } from "./skia-painter.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function render(scheme: "light" | "dark") {
  const { width, height } = PAINT_RECIPES_SIZE;
  const root = paintRecipesFixture();
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-paint-recipes.test.ts:30: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette(scheme),
    colorScheme: scheme,
    scale: 1,
    clock: { now: () => 0 },
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  renderer.draw(renderer.tree(root.id));
  const image = surface.makeImageSnapshot();
  const pixel = (x: number, y: number) =>
    Array.from(
      requireFixture(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paint-recipes.test.ts:59: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
      ),
    ).slice(0, 3);
  const png = process.env.YORE_RECIPE_PNG;
  if (png)
    writeFileSync(
      png.replace(/\.png$/, `-${scheme}.png`),
      requireFixture(
        image.encodeToBytes(),
        "skia-paint-recipes.test.ts:68: expected image.encodeToBytes()",
      ),
    );
  return {
    pixel,
    dispose() {
      image.delete();
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

const near = (actual: number[], expected: readonly number[], tolerance = 3) =>
  actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance);

test("the typed recipes paint their looks on Skia", () => {
  const frame = render("light");
  try {
    const palette = themePalette("light");
    // Select and Input draw the field's input-coloured face, not the window.
    expect(near(frame.pixel(60, 30), palette.input.rgb)).toBe(true);
    expect(near(frame.pixel(60, 60), palette.input.rgb)).toBe(true);
    // Taskbar Start: its own wash.
    expect(near(frame.pixel(143, 13), palette.start.rgb)).toBe(true);
    // The text area and listbox are framed fields too.
    expect(near(frame.pixel(200, 70), palette.input.rgb)).toBe(true);
    expect(near(frame.pixel(100, 95), palette.window.rgb)).toBe(true);
  } finally {
    frame.dispose();
  }
});

test("the Start wash follows dark mode", () => {
  const light = render("light"),
    dark = render("dark");
  try {
    expect(near(light.pixel(143, 13), themePalette("light").start.rgb)).toBe(true);
    expect(near(dark.pixel(143, 13), themePalette("dark").start.rgb)).toBe(true);
  } finally {
    light.dispose();
    dark.dispose();
  }
});

test("a y spin projects the box in perspective about its centre", () => {
  const rect = { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 };
  const spin = {
    kind: "spin",
    axis: "y",
    durationMs: 1000,
    perspective: 80,
    tiltXDegrees: 0,
  } as const;
  const at = (matrix: number[], x: number, y: number) => {
    const w =
      requireFixture(matrix[6], "expected perspective x") * x +
      requireFixture(matrix[7], "expected perspective y") * y +
      requireFixture(matrix[8], "expected perspective origin");
    return [
      (requireFixture(matrix[0], "expected transform xx") * x +
        requireFixture(matrix[1], "expected transform xy") * y +
        requireFixture(matrix[2], "expected transform x offset")) /
        w,
      (requireFixture(matrix[3], "expected transform yx") * x +
        requireFixture(matrix[4], "expected transform yy") * y +
        requireFixture(matrix[5], "expected transform y offset")) /
        w,
    ];
  };
  // At rest it is the identity; a quarter turn folds it onto its axis.
  expect(at(spinMatrix(spin, rect, 0), 18, 18).map((v) => Math.round(v))).toEqual([18, 18]);
  expect(at(spinMatrix(spin, rect, 0.25), 18, 9)[0]).toBeCloseTo(9, 5);
  // A flat spin's half turn swaps opposite corners.
  const flat = { kind: "spin", axis: "z", durationMs: 1000 } as const;
  expect(at(spinMatrix(flat, rect, 0.5), 0, 0).map((v) => Math.round(v))).toEqual([18, 18]);
});
