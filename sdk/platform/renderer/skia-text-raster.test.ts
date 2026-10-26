import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaTextRaster, type RasterParagraphInput } from "./skia-text-raster.ts";
import { SkiaText } from "./skia-text.ts";
import { singleFaceFontAssets } from "../font-assets.ts";
import type { SkiaApi } from "./skia-api.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const fonts = singleFaceFontAssets({ ui: face });
const input: RasterParagraphInput = {
  text: "one two three four five six seven eight ".repeat(150),
  style: { family: "ui", size: 16, wordBreak: "break-word" },
  width: 180,
  color: [0, 0, 0, 1],
  colors: {},
  styled: null,
  wrap: null,
};
const tile = { left: 0, top: 0, width: 180, height: 128, scale: 1 };
function fixture(limits?: { entries: number; units: number }) {
  let layouts = 0,
    live = 0;
  const tracked: SkiaApi = {
    ...kit,
    ParagraphBuilder: {
      ...kit.ParagraphBuilder,
      MakeFromFontCollection(style, collection) {
        const b = kit.ParagraphBuilder.MakeFromFontCollection(style, collection);
        const build = b.build.bind(b);
        b.build = () => {
          const p = build(),
            layout = p.layout.bind(p),
            dispose = p.delete.bind(p);
          live++;
          p.layout = (width) => {
            layouts++;
            layout(width);
          };
          p.delete = () => {
            live--;
            dispose();
          };
          return p;
        };
        return b;
      },
    },
  };
  return {
    raster: new SkiaTextRaster(tracked, fonts, limits),
    layouts: () => layouts,
    live: () => live,
  };
}
function direct(request: RasterParagraphInput, top: number, height: number) {
  const text = new SkiaText(kit, fonts),
    surface = kit.MakeSurface(180, height)!;
  const canvas = surface.getCanvas(),
    paint = new kit.Paint();
  paint.setColor(kit.BLACK);
  canvas.clear(kit.TRANSPARENT);
  canvas.translate(0, -top);
  try {
    text.draw(canvas, request.text, request.style, 0, 0, request.width, paint, request.styled, {
      color: (value) => Float32Array.from(request.colors[JSON.stringify(value)] ?? request.color),
      icon: () => {},
    });
    return canvas.readPixels(0, 0, {
      width: 180,
      height,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  } finally {
    paint.delete();
    text.dispose();
    surface.dispose();
  }
}

test("visible tiles match direct paragraph pixels without relayout on scrolling", () => {
  const f = fixture();
  try {
    const first = f.raster.raster(input, tile);
    expect(first.pixels).toEqual(direct(input, 0, 128));
    const layouts = f.layouts();
    expect(layouts).toBeGreaterThan(0);
    const next = f.raster.raster(input, { ...tile, top: 128 });
    expect(next.pixels).toEqual(direct(input, 128, 128));
    expect(f.layouts()).toBe(layouts);
    expect(f.live()).toBe(1);
    f.raster.raster({ ...input, width: 150 }, tile);
    expect(f.layouts()).toBeGreaterThan(layouts);
  } finally {
    f.raster.dispose();
  }
  expect(f.live()).toBe(0);
});

test("styled retained paragraphs preserve colors and reuse the layout for selection", () => {
  const styled: RasterParagraphInput = {
    ...input,
    styled: {
      state: {
        text: input.text,
        ranges: [{ start: 0, end: 1000, format: { weight: 700, foreground: "accent" } }],
        links: [],
      },
    },
    colors: { '"accent"': [1, 0, 0, 1] },
  };
  const f = fixture();
  try {
    expect(f.raster.raster(styled, tile).pixels).toEqual(direct(styled, 0, 128));
    const layouts = f.layouts();
    const before = f.raster.raster(styled, tile).pixels;
    const selected = f.raster.raster(styled, tile, {
      from: 0,
      to: 20,
      color: new Float32Array([0, 0, 1, 1]),
    });
    expect(selected.pixels).not.toEqual(before);
    expect(f.layouts()).toBe(layouts);
  } finally {
    f.raster.dispose();
  }
  expect(f.live()).toBe(0);
});

test("retained layouts evict native handles and reject oversized raster allocation", () => {
  const f = fixture({ entries: 1, units: 100_000 });
  try {
    f.raster.raster(input, tile);
    f.raster.raster({ ...input, width: 150 }, tile);
    expect(f.live()).toBe(1);
    expect(() => f.raster.raster(input, { ...tile, width: 513 })).toThrow("512");
    expect(() => f.raster.raster({ ...input, text: "x".repeat(100_001) }, tile)).toThrow("budget");
  } finally {
    f.raster.dispose();
  }
  expect(f.live()).toBe(0);
});
