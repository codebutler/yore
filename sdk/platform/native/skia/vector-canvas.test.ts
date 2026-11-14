import { required as requireFixture } from "../../../std/testing/required.ts";
// VectorCanvas on the native (Bun FFI + Skia) binding: the same painter the
// browser's CanvasKit runs, held to the same DOM export. Needs a library
// built from this tree: YORE_SKIA_FFI_LIBRARY=<dylib> YORE_SKIA_GPU_TESTS=1.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Color } from "../../../std/color.ts";
import { resolveThemeColor, themePalette } from "../../theme-palette.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { SkiaVectorCanvasPainter } from "../../renderer/skia-vector-canvas.ts";
import type { ThemeColor } from "../../renderer/types.ts";
import type { VectorCanvasState } from "../../renderer/vector-canvas-contract.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

const fixture = (name: string) =>
  readFileSync(new URL(`../../renderer/fixtures/${name}`, import.meta.url));

function setup() {
  const { kit } = createNativeSkia(
    requireFixture(library, "vector-canvas.test.ts:23: expected library"),
  );
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face }));
  const palette = themePalette("light");
  const painter = new SkiaVectorCanvasPainter(kit, text, (value: ThemeColor) => {
    const { rgb, opacity } = resolveThemeColor(value, palette, palette.foreground, "light");
    return kit.Color(rgb[0], rgb[1], rgb[2], opacity);
  });
  const read = (png: Uint8Array) => {
    const image = requireFixture(
      kit.MakeImageFromEncoded(png),
      "vector-canvas.test.ts:34: expected kit.MakeImageFromEncoded(png)",
    );
    try {
      const width = image.width();
      const surface = requireFixture(
        kit.MakeSurface(width, image.height()),
        "vector-canvas.test.ts:37: expected kit.MakeSurface(width, image.height())",
      );
      try {
        surface.getCanvas().clear(kit.TRANSPARENT);
        surface.getCanvas().drawImage(image, 0, 0);
        const data = surface.getCanvas().readPixels(0, 0, {
          width,
          height: image.height(),
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }) as Uint8Array;
        return {
          data,
          width,
          height: image.height(),
          at: (x: number, y: number) =>
            Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)),
        };
      } finally {
        surface.dispose();
      }
    } finally {
      image.delete();
    }
  };
  const raster = (scene: VectorCanvasState) =>
    read(
      Uint8Array.from(
        Buffer.from(
          painter
            .rasterize(scene, 1, undefined, (error) => {
              throw error;
            })
            .split(",")[1],
          "base64",
        ),
      ),
    );
  return {
    painter,
    read,
    raster,
    dispose() {
      painter.dispose();
      text.dispose();
    },
  };
}

function scene(): VectorCanvasState {
  const revive = (value: unknown, key = ""): unknown => {
    if (key === "color" && typeof value === "string") return Color.parse(value);
    if (Array.isArray(value)) return value.map((item) => revive(item));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v, k)]));
    return value;
  };
  return revive(JSON.parse(fixture("vector-canvas-scene.json").toString())) as VectorCanvasState;
}

gpuTest("native Skia draws the fixture scene as the DOM exported it", () => {
  const native = setup();
  try {
    const skia = native.raster(scene());
    const dom = native.read(fixture("vector-canvas-export.png"));
    expect([skia.width, skia.height]).toEqual([dom.width, dom.height]);
    expect(skia.at(150, 30)).toEqual([40, 70, 140, 255]);
    expect(skia.at(45, 185)[3]).toBe(0);
    let total = 0;
    for (let index = 0; index < dom.data.length; index++)
      total += Math.abs(skia.data[index] - dom.data[index]);
    expect(total / dom.data.length).toBeLessThan(3);
  } finally {
    native.dispose();
  }
});

gpuTest("native Skia gives text a gradient, an outline and a blur", () => {
  const native = setup();
  const words = {
    kind: "text" as const,
    x: 10,
    y: 5,
    value: "HHHHHHHH",
    fontFamily: "VT323",
    fontSize: 40,
  };
  const raster = (node: VectorCanvasState["content"][number]) => {
    const png = native.raster({ width: 200, height: 60, content: [node], overlay: [] });
    const where = (test: (rgba: number[]) => boolean) => {
      const out: [number, number][] = [];
      for (let y = 0; y < png.height; y++)
        for (let x = 0; x < png.width; x++) if (test(png.at(x, y))) out.push([x, y]);
      return out;
    };
    return { png, where };
  };
  try {
    const gradient = raster({
      ...words,
      paint: {
        type: "linear-gradient",
        angle: 0,
        stops: [
          { offset: 0, color: Color.hex("#ff0000") },
          { offset: 1, color: Color.hex("#0000ff") },
        ],
      },
    });
    const ink = gradient.where((rgba) => rgba[3] === 255);
    const left = ink.reduce((a, b) => (b[0] < a[0] ? b : a));
    const right = ink.reduce((a, b) => (b[0] > a[0] ? b : a));
    expect(gradient.png.at(...left)[0]).toBeGreaterThan(200);
    expect(gradient.png.at(...right)[2]).toBeGreaterThan(200);

    const solid = raster({ ...words, paint: { type: "solid", color: Color.hex("#000000") } });
    const filled = solid.where((rgba) => rgba[3] === 255);
    const outlined = raster({
      ...words,
      paint: { type: "none" },
      stroke: { color: Color.hex("#00aa00"), width: 1 },
    });
    const green = outlined.where((rgba) => rgba[1] > 120 && rgba[0] < 60 && rgba[3] > 200);
    expect(green.length).toBeGreaterThan(100);
    expect(filled.some(([x, y]) => outlined.png.at(x, y)[3] === 0)).toBe(true);

    const blurred = raster({
      ...words,
      paint: { type: "solid", color: Color.hex("#000000") },
      effects: [{ type: "blur", amount: 3 }],
    });
    const soft = (r: typeof solid) => r.where((rgba) => rgba[3] > 0 && rgba[3] < 200).length;
    expect(soft(blurred)).toBeGreaterThan(soft(solid) * 3);
  } finally {
    native.dispose();
  }
});
