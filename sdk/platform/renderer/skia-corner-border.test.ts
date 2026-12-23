import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Table } from "../../gui/internal/widgets/table.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { colorPaint } from "../../gui/canvas-surface.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const font = readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url));
const border = (rgb: readonly [number, number, number], width: number) => ({
  width,
  pattern: "solid" as const,
  color: colorPaint(rgbColor(...rgb)),
});

function render(children: readonly Box[], width = 100, height = 40, scale = 1) {
  const root = new Box()
    .w(width / scale)
    .h(height / scale)
    .background(rgbColor(230, 230, 230))
    .children(children);
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-corner-border.test.ts:27: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: new Uint8Array(font) });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale,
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
  const pixels = requireFixture(
    image.readPixels(0, 0, {
      width,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    }),
    "skia-corner-border.test.ts:51: expected image.readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, })",
  );
  image.delete();
  mounted.dispose();
  text.dispose();
  surface.dispose();
  return (x: number, y: number) =>
    Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
}

test("scalar and equivalent named corners paint byte-identical solid borders", () => {
  const scalar = new Box()
    .absolute()
    .left(0)
    .top(0)
    .w(40)
    .h(40)
    .background(rgbColor(20, 30, 40))
    .border(rgbColor(200, 20, 30), 4)
    .rounded(9);
  const named = new Box()
    .w(40)
    .h(40)
    .paint({
      background: colorPaint(rgbColor(20, 30, 40)),
      border: border([200, 20, 30], 4),
      radius: { topLeft: 9, topRight: 9, bottomRight: 9, bottomLeft: 9 },
    });
  const scalarPixel = render([scalar], 40, 40);
  const namedPixel = render([named], 40, 40);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) expect(scalarPixel(x, y)).toEqual(namedPixel(x, y));
});

test("uniform and structurally equal per-edge translucent borders paint byte-identically", () => {
  const color = { rgb: [200, 20, 30] as const, opacity: 0.45 };
  const uniform = new Box()
    .w(40)
    .h(40)
    .paint({
      background: colorPaint(rgbColor(20, 30, 40)),
      border: { width: 4, pattern: "solid", color },
      radius: { topLeft: 9, topRight: 4, bottomRight: 7, bottomLeft: 2 },
    });
  const edge = () => ({
    width: 4,
    pattern: "solid" as const,
    color: { ...color },
  });
  const explicit = new Box()
    .w(40)
    .h(40)
    .paint({
      background: colorPaint(rgbColor(20, 30, 40)),
      borderTop: edge(),
      borderRight: edge(),
      borderBottom: edge(),
      borderLeft: edge(),
      radius: { topLeft: 9, topRight: 4, bottomRight: 7, bottomLeft: 2 },
    });
  const uniformPixel = render([uniform], 40, 40);
  const explicitPixel = render([explicit], 40, 40);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) expect(uniformPixel(x, y)).toEqual(explicitPixel(x, y));
});

test("solid per-edge borders omit zero sides and keep colors in non-overlapping regions", () => {
  const item = new Box()
    .w(40)
    .h(30)
    .paint({
      background: colorPaint(rgbColor(180, 40, 190)),
      radius: { topLeft: 8, topRight: 4, bottomRight: 10, bottomLeft: 2 },
      borderTop: border([220, 20, 30], 3),
      borderRight: border([20, 180, 40], 5),
      borderBottom: border([20, 80, 230], 7),
      borderLeft: border([220, 180, 20], 0),
    });
  const pixel = render([item], 40, 30);
  expect(pixel(0, 15)).toEqual([180, 40, 190, 255]);
  expect(pixel(20, 1)).toEqual([220, 20, 30, 255]);
  expect(pixel(38, 15)).toEqual([20, 180, 40, 255]);
  expect(pixel(20, 27)).toEqual([20, 80, 230, 255]);
  expect(pixel(0, 0)).toEqual([230, 230, 230, 255]);
});

test("an explicit zero edge suppresses a uniform solid border", () => {
  const item = new Box()
    .w(40)
    .h(30)
    .paint({
      background: colorPaint(rgbColor(180, 40, 190)),
      border: border([220, 20, 30], 3),
      borderLeft: border([220, 20, 30], 0),
    });
  const pixel = render([item], 40, 30);
  expect(pixel(0, 15)).toEqual([180, 40, 190, 255]);
  expect(pixel(20, 1)).toEqual([220, 20, 30, 255]);
  expect(pixel(38, 15)).toEqual([220, 20, 30, 255]);
  expect(pixel(20, 28)).toEqual([220, 20, 30, 255]);
});

test("an oversized solid edge is cropped by the fixed raster surface", () => {
  const item = new Box()
    .w(40)
    .h(30)
    .paint({
      background: colorPaint(rgbColor(180, 40, 190)),
      borderLeft: border([220, 20, 30], 70),
    });
  const pixel = render([item], 40, 30);
  expect(pixel(0, 0)).toEqual([220, 20, 30, 255]);
  expect(pixel(20, 15)).toEqual([220, 20, 30, 255]);
  expect(pixel(39, 29)).toEqual([220, 20, 30, 255]);
});

test("a clipped box paints its outline outside its own overflow clip", () => {
  const item = new Box()
    .absolute()
    .left(20)
    .top(10)
    .w(30)
    .h(20)
    .clip()
    .background(rgbColor(20, 80, 230))
    .outline(rgbColor(220, 20, 30), 2);
  const pixel = render([item], 70, 50);
  expect(pixel(35, 20)).toEqual([20, 80, 230, 255]);
  expect(pixel(19, 20)).toEqual([220, 20, 30, 255]);
  expect(pixel(16, 20)).toEqual([230, 230, 230, 255]);
});

test("rounded overflow clipping constrains child paint and child hit testing", () => {
  const child = new Box()
    .absolute()
    .inset(0)
    .background(rgbColor(20, 80, 230))
    .cursor("copy");
  const item = new Box()
    .relative()
    .clip()
    .w(100)
    .h(100)
    .cursor("pointer")
    .paint({
      radius: { topLeft: 60, topRight: 40, bottomRight: 0, bottomLeft: 0 },
      borderLeft: border([220, 20, 30], 70),
    })
    .child(child);
  const root = new Box()
    .w(100)
    .h(100)
    .background(rgbColor(230, 230, 230))
    .cursor("crosshair")
    .child(item);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-corner-border.test.ts:211: expected kit.MakeSurface(100, 100)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    const pixels = requireFixture(
      image.readPixels(0, 0, {
        width: 100,
        height: 100,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-corner-border.test.ts:237: expected image.readPixels(0, 0, { width: 100, height: 100, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
    );
    image.delete();
    const pixel = (x: number, y: number) =>
      Array.from(pixels.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4));

    expect(pixel(99, 1)).toEqual([230, 230, 230, 255]);
    expect(pixel(95, 5)).toEqual([230, 230, 230, 255]);
    expect(pixel(75, 50)).toEqual([20, 80, 230, 255]);
    expect(pixel(1, 50)).toEqual([220, 20, 30, 255]);

    for (const [x, y, cursor] of [
      [99, 1, "crosshair"],
      [95, 5, "crosshair"],
      [75, 50, "copy"],
      [1, 50, "pointer"],
    ] as const) {
      renderer.pointer(tree, { type: "move", x, y, pointerId: 1 });
      expect(renderer.pointerCursor(tree)).toBe(cursor);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("asymmetric rounded hit geometry matches the normalized painted border", () => {
  const item = new Box()
    .w(100)
    .h(100)
    .cursor("copy")
    .paint({
      radius: { topLeft: 60, topRight: 40, bottomRight: 0, bottomLeft: 0 },
      borderTop: border([220, 20, 20], 0),
      borderRight: border([220, 20, 20], 0),
      borderBottom: border([220, 20, 20], 0),
      borderLeft: border([220, 20, 20], 70),
    });
  const root = new Box().w(100).h(100).cursor("crosshair").child(item);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-corner-border.test.ts:282: expected kit.MakeSurface(100, 100)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    for (const [x, y, cursor] of [
      [1, 1, "crosshair"],
      [30, 10, "copy"],
      [60, 1, "copy"],
      [99, 1, "crosshair"],
      [75, 50, "copy"],
      [1, 99, "copy"],
    ] as const) {
      renderer.pointer(tree, { type: "move", x, y, pointerId: 1 });
      expect(renderer.pointerCursor(tree)).toBe(cursor);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("ellipsis clips composed child paint at the cell edge", () => {
  const child = new Box()
    .w(80)
    .h(20)
    .flexNone()
    .background(rgbColor(220, 20, 30));
  const cell = new Box().w(40).h(20).ellipsis().child(child);
  const pixel = render([cell], 100, 30);
  expect(pixel(20, 10)).toEqual([220, 20, 30, 255]);
  expect(pixel(50, 10)).toEqual([230, 230, 230, 255]);
});

for (const [scale, thick] of [
  [1.25, 1],
  [1.5, 1],
  [1.75, 1],
  [2, 2],
  [2.5, 2],
] as const)
  test(`every side of a box is as thick as the others at ${String(scale * 100)} %`, () => {
    const line = [200, 20, 30] as const,
      gray = [230, 230, 230],
      white = [255, 255, 255];
    for (const [at, radius] of [0, 1, 2, 3, 5, 7].flatMap((at) => [
      [at, 0],
      [at, 3],
    ]) as [number, number][]) {
      const box = new Box()
        .rounded(radius)
        .absolute()
        .left(at)
        .top(at)
        .w(20)
        .h(13)
        .background(rgbColor(255, 255, 255))
        .border(rgbColor(...line), 1);
      const pixel = render([box], 100, 60, scale);
      const runs = (read: (step: number) => number[], length: number) => {
        const found: [string, number][] = [];
        for (let step = 0; step < length; step++) {
          const rgb = String(read(step).slice(0, 3));
          const last = found.at(-1);
          if (last?.[0] === rgb) last[1]++;
          else found.push([rgb, 1]);
        }
        // The page before and after the box, which begins at the edge once.
        return found.filter(([rgb]) => rgb !== String(gray));
      };
      const middle = Math.round((at + 6) * scale);
      for (const [across, size] of [
        [runs((x) => pixel(x, middle), 90), 20],
        [runs((y) => pixel(middle, y), 60), 13],
      ] as const) {
        expect(across.map(([rgb]) => rgb)).toEqual([String(line), String(white), String(line)]);
        expect([across[0]?.[1], across[2]?.[1]]).toEqual([thick, thick]);
        const whole = across.reduce((sum, [, run]) => sum + run, 0);
        expect(Math.abs(whole - size * scale)).toBeLessThan(1);
      }
    }
  });

test("nothing shows between a filled line and the boxes beside it, at any scale", () => {
  const white = rgbColor(255, 255, 255);
  for (const scale of [1.1, 1.25, 1.5, 1.75])
    for (let at = 0; at < 20; at++) {
      const strip = (top: number, high: number, color: ReturnType<typeof rgbColor>) =>
        new Box().absolute().left(0).top(top).w(20).h(high).background(color);
      const height = Math.round(50 * scale);
      const pixel = render(
        [strip(0, 10 + at, white), strip(10 + at, 1, rgbColor(0, 0, 0)), strip(11 + at, 10, white)],
        10,
        height,
        scale,
      );
      const end = Math.round((21 + at) * scale);
      const column = Array.from({ length: end }, (_, y) => pixel(5, y)[0] ?? -1);
      expect(column.filter((red) => red !== 0 && red !== 255)).toEqual([]);
      expect(column).toContain(0);
    }
});

test("nothing shows between a table's cells and the lines that part them", () => {
  const [white, line] = [rgbColor(255, 255, 255), rgbColor(0, 0, 0)];
  for (const scale of [1.1, 1.25, 1.5, 1.75])
    for (let high = 10; high < 16; high++) {
      const table = new Table()
        .absolute()
        .left(0)
        .top(0)
        .w(20)
        .background(rgbColor(255, 0, 0));
      for (let i = 0; i < 6; i++) {
        const cell = table.body().row().cell("").w(20).h(high).padding(0).background(white);
        cell.borderBottom(line);
      }
      const pixel = render([table], 10, Math.round(6 * (high + 2) * scale), scale);
      const end = Math.floor(6 * high * scale);
      const column = Array.from({ length: end }, (_, y) => pixel(5, y).slice(0, 3).join());
      expect(new Set(column)).toEqual(new Set(["255,255,255", "0,0,0"]));
    }
});
