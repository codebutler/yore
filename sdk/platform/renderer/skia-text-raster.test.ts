import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaTextRaster, type RasterParagraphInput } from "./skia-text-raster.ts";
import { SkiaTextTiles } from "./skia-text-tiles.ts";
import { SkiaText } from "./skia-text.ts";
import { DRAW_CACHE_CODE_UNITS } from "./skia-paragraph.ts";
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
const baseInput = input;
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
    surface = requireFixture(
      kit.MakeSurface(180, height),
      "skia-text-raster.test.ts:66: expected kit.MakeSurface(180, height)",
    );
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

test("a long paragraph tile paints its resolved text shadow", () => {
  const shadowed = {
    ...input,
    text: "shadow ".repeat(9500),
    style: {
      ...input.style,
      nowrap: true,
      textShadow: { color: { token: "accent", opacity: 1 }, offsetX: 2, offsetY: 2, blur: 0 },
      resolvedTextShadow: kit.RED,
    },
  } satisfies RasterParagraphInput;
  expect(shadowed.text.length).toBeGreaterThan(DRAW_CACHE_CODE_UNITS);
  const f = fixture();
  try {
    expect(f.raster.raster(shadowed, tile).pixels).toEqual(direct(shadowed, 0, tile.height));
  } finally {
    f.raster.dispose();
  }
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

test("measurement and raster share one prepared native layout, and owner eviction frees it", () => {
  const f = fixture();
  try {
    const request = {
      text: input.text,
      style: input.style,
      width: input.width,
      styled: input.styled,
      wrap: input.wrap,
    };
    const metrics = f.raster.measure(request, input);
    const count = f.layouts();
    const painted = f.raster.raster(input, tile);
    expect(painted.metrics).toEqual(metrics);
    expect(painted.glyphs.length).toBeGreaterThan(0);
    expect(f.layouts()).toBe(count);
    f.raster.drop(input);
    expect(f.live()).toBe(0);
    expect(() => f.raster.raster({ ...input, text: "x".repeat(2_100_000) }, tile)).toThrow(
      "budget",
    );
  } finally {
    f.raster.dispose();
  }
});

test.each([
  ["plain text", baseInput],
  [
    "mixed-direction graphemes",
    { ...baseInput, text: "office e\u0301 🙂 العربية one two three ".repeat(200) },
  ],
] as const)(
  "worker geometry matches native selection and caret offsets: %s",
  async (_name, input) => {
    const f = fixture();
    const surface = requireFixture(
      kit.MakeSurface(180, 128),
      "skia-text-raster.test.ts:210: expected kit.MakeSurface(180, 128)",
    );
    const canvas = surface.getCanvas();
    const native = new SkiaText(kit, fonts);
    const tiles = new SkiaTextTiles(
      kit,
      (request, rect) => fixturePromise(() => f.raster.raster(request, rect)),
      () => {},
    );
    const metrics = f.raster.raster(input, tile).metrics;
    const selection = { from: 0, to: 7, color: kit.BLUE };
    const draw = () => tiles.draw(canvas, input, 0, 0, metrics, selection, null);
    try {
      tiles.beginFrame();
      draw();
      await Bun.sleep(0);
      const count = f.layouts();
      canvas.clear(kit.TRANSPARENT);
      tiles.beginFrame();
      draw();
      const actual = canvas.readPixels(0, 0, {
        width: 180,
        height: 128,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      expect(actual).toEqual(f.raster.raster(input, tile, selection).pixels);
      for (const x of [1, 8, 25, 59, 178])
        for (const y of [8, 28, 50]) {
          const hit = tiles.hit(
            { text: input.text, style: input.style, width: input.width, styled: null, wrap: null },
            x,
            y,
          );
          expect(hit?.offset).toBe(
            native.offsetAt(input.text, input.style, input.width, null, x, y),
          );
        }
      expect(f.layouts()).toBe(count);
    } finally {
      tiles.dispose();
      native.dispose();
      surface.dispose();
      f.raster.dispose();
    }
  },
);

test("link color hover paints immediately from cached geometry and matches native pixels", async () => {
  const request: RasterParagraphInput = {
    ...input,
    styled: {
      state: {
        text: input.text,
        ranges: [{ start: 0, end: 20, link: 0, format: {} }],
        links: [{ href: "https://example.test", hover: { foreground: "accent" } }],
      },
    },
    colors: { '"accent"': [0, 0, 1, 1] },
  };
  const f = fixture(),
    surface = requireFixture(
      kit.MakeSurface(180, 128),
      "skia-text-raster.test.ts:271: expected kit.MakeSurface(180, 128)",
    ),
    canvas = surface.getCanvas();
  let calls = 0;
  const tiles = new SkiaTextTiles(
    kit,
    (value, rect) => {
      return fixturePromise(() => {
        calls++;
        return f.raster.raster(value, rect);
      });
    },
    () => {},
  );
  const metrics = f.raster.raster(request, tile).metrics;
  const paint = { color: () => kit.BLUE, icon: () => {} };
  try {
    tiles.beginFrame();
    tiles.draw(canvas, request, 0, 0, metrics, null, paint);
    await Bun.sleep(0);
    const hovered = {
      ...request,
      styled: {
        ...requireFixture(request.styled, "skia-text-raster.test.ts:288: expected request.styled"),
        hoverLink: 0,
      },
    };
    canvas.clear(kit.TRANSPARENT);
    tiles.beginFrame();
    tiles.draw(canvas, hovered, 0, 0, metrics, null, paint);
    const pixels = canvas.readPixels(0, 0, {
      width: 180,
      height: 128,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
    expect(pixels).toEqual(f.raster.raster(hovered, tile).pixels);
    await Bun.sleep(0);
    expect(calls).toBe(1);
  } finally {
    tiles.dispose();
    surface.dispose();
    f.raster.dispose();
  }
});

test("worker editing paragraphs preserve full-line geometry and clipped pixels without reshaping", () => {
  const f = fixture();
  const text = new SkiaText(kit, fonts);
  const value = "abc אבג e\u0301 😀 ".repeat(1500);
  const request: RasterParagraphInput = {
    ...input,
    text: value,
    editing: true,
    style: { family: "ui", size: 16, nowrap: true, lineHeight: 1.4 },
    styled: {
      state: {
        text: value + "\u200b",
        ranges: [{ start: 0, end: 20, format: { underline: true } }],
        links: [],
      },
    },
  };
  const direct = text.editingLayout(
    value,
    request.style,
    request.width,
    kit.BLACK,
    request.styled,
    { color: () => kit.BLACK, icon: () => {} },
  );
  try {
    for (const offset of [0, 4, 7, 11, 9999, value.length]) {
      for (const affinity of [-1, 0, 1] as const) {
        const actual = f.raster.query(request, "caret", [offset, affinity, 0]);
        expect(actual).toEqual(direct.caret(offset, affinity));
      }
      const caret = direct.caret(offset);
      expect(f.raster.query(request, "hit", [caret.left, caret.top + 2])).toBe(
        direct.hit(caret.left, caret.top + 2),
      );
      expect(f.raster.query(request, "hitRange", [caret.left, caret.top + 2])).toEqual(
        direct.hitRange(caret.left, caret.top + 2),
      );
    }
    expect(f.raster.query(request, "ranges", [3, 19000, 0])).toEqual(direct.ranges(3, 19000));
    expect(f.raster.query(request, "getLineMetrics", [])).toEqual(direct.getLineMetrics());
    const layouts = f.layouts();
    for (const left of [0, 50000, direct.width - 180]) {
      const result = f.raster.raster(request, { ...tile, left }, null);
      const surface = requireFixture(
        kit.MakeSurface(tile.width, tile.height),
        "skia-text-raster.test.ts:353: expected kit.MakeSurface(tile.width, tile.height)",
      );
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        direct.draw(canvas, -left, 0);
        const pixels = canvas.readPixels(0, 0, {
          width: tile.width,
          height: tile.height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        });
        expect(result.pixels).toEqual(pixels);
      } finally {
        surface.dispose();
      }
    }
    expect(f.layouts()).toBe(layouts);
    f.raster.drop(request);
    expect(f.live()).toBe(0);
  } finally {
    direct.dispose();
    text.dispose();
    f.raster.dispose();
  }
});
