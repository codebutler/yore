import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type {
  SkiaApi,
  SkiaCanvas,
  SkiaFontCollection,
  SkiaParagraph,
  SkiaParagraphBuilder,
  SkiaTypefaceFontProvider,
} from "./skia-api.ts";
import { SkiaText } from "./skia-text.ts";
import type { ParagraphTypography } from "./skia-paragraph.ts";
import type { TypographyState } from "./types.ts";
import { CORE_FONT_FACES, CORE_FONT_ASSETS, type LoadedCoreFonts } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const style: TypographyState = { family: "ui", size: 20 };

function fixture(fonts?: LoadedCoreFonts, missing?: readonly number[]) {
  const counts = { builds: 0, layouts: 0, deleted: 0 };
  const deleted = new Set<SkiaParagraph>();
  const failures = new Map<object, unknown>();
  const paragraphs: SkiaParagraph[] = [];
  const builders: SkiaParagraphBuilder[] = [];
  const providers: SkiaTypefaceFontProvider[] = [];
  const collections: SkiaFontCollection[] = [];
  const built: SkiaFontCollection[] = [];
  const cleanup = { builders: 0, providers: 0, collections: 0 };
  const tracked: SkiaApi = {
    ...kit,
    TypefaceFontProvider: {
      ...kit.TypefaceFontProvider,
      Make() {
        const provider = kit.TypefaceFontProvider.Make();
        providers.push(provider);
        const dispose = provider.delete.bind(provider);
        provider.delete = () => {
          cleanup.providers++;
          dispose();
          if (failures.has(provider)) throw failures.get(provider);
        };
        return provider;
      },
    },
    FontCollection: {
      Make() {
        const collection = kit.FontCollection.Make();
        collections.push(collection);
        const dispose = collection.delete.bind(collection);
        collection.delete = () => {
          cleanup.collections++;
          dispose();
          if (failures.has(collection)) throw failures.get(collection);
        };
        return collection;
      },
    },
    ParagraphBuilder: {
      ...kit.ParagraphBuilder,
      MakeFromFontCollection(style, collection) {
        built.push(collection);
        const builder = kit.ParagraphBuilder.MakeFromFontCollection(style, collection);
        builders.push(builder);
        const deleteBuilder = builder.delete.bind(builder);
        builder.delete = () => {
          cleanup.builders++;
          deleteBuilder();
          if (failures.has(builder)) throw failures.get(builder);
        };
        const build = builder.build.bind(builder);
        builder.build = () => {
          counts.builds++;
          const paragraph = build();
          paragraphs.push(paragraph);
          if (missing) paragraph.unresolvedCodepoints = () => [...missing];
          const layout = paragraph.layout.bind(paragraph);
          const dispose = paragraph.delete.bind(paragraph);
          paragraph.layout = (width) => {
            counts.layouts++;
            layout(width);
          };
          paragraph.delete = () => {
            expect(deleted.has(paragraph)).toBe(false);
            deleted.add(paragraph);
            counts.deleted++;
            dispose();
            if (failures.has(paragraph)) throw failures.get(paragraph);
          };
          return paragraph;
        };
        return builder;
      },
    },
  };
  const text = new SkiaText(tracked, fonts ?? { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(240, 80),
    "skia-paragraph-cache.test.ts:103: expected kit.MakeSurface(240, 80)",
  );
  const canvas = surface.getCanvas();
  const paint = new kit.Paint();
  paint.setColor(kit.WHITE);
  const draw = (value = "one two", typography = style, width = 200, target: SkiaCanvas = canvas) =>
    text.draw(target, value, typography, 2, 3, width, paint);
  const pixels = () => {
    const image = surface.makeImageSnapshot();
    try {
      return requireFixture(
        image.readPixels(0, 0, {
          width: 240,
          height: 80,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paragraph-cache.test.ts:112: expected image.readPixels(0, 0, { width: 240, height: 80, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
    } finally {
      image.delete();
    }
  };
  return {
    counts,
    deleted,
    failures,
    paragraphs,
    builders,
    providers,
    collections,
    built,
    cleanup,
    text,
    canvas,
    paint,
    draw,
    pixels,
    dispose() {
      text.dispose();
      paint.delete();
      surface.dispose();
    },
  };
}

function intercept(canvas: SkiaCanvas, draw: SkiaCanvas["drawParagraph"]): SkiaCanvas {
  return new Proxy(canvas, {
    get(target, key): unknown {
      if (key === "drawParagraph") return draw;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("repeated plain paint retains exact metrics and pixels without reshaping", () => {
  const f = fixture();
  try {
    f.canvas.clear(kit.BLACK);
    const metrics = f.draw();
    const before = f.pixels();
    for (let i = 0; i < 20; i++) {
      f.canvas.clear(kit.BLACK);
      expect(f.draw()).toEqual(metrics);
    }
    expect(f.pixels()).toEqual(before);
    expect(f.counts).toEqual({ builds: 1, layouts: 2, deleted: 0 });
    f.canvas.save();
    f.canvas.translate(5, 6);
    f.text.draw(f.canvas, "one two", style, 40, 15, 200, f.paint);
    f.canvas.restore();
    expect(f.counts.builds).toBe(1);
    expect(f.text.resourceCount).toBe(2);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(1);
  expect(f.text.resourceCount).toBe(0);
});

test("width, authored style, text and paint color select independent paragraphs", () => {
  const f = fixture();
  try {
    const initial = f.draw();
    expect(f.draw("one two", style, 40).height).toBeGreaterThan(initial.height);
    f.draw("one two", { ...style, weight: 700 });
    f.draw("one two", { ...style, letterSpacing: 0.1 });
    f.draw("one two", { ...style, lineHeight: { unit: "px", value: 30 } });
    f.draw("one TWO");
    f.paint.setColor(kit.Color4f(1, 0, 0, 1));
    f.draw();
    f.paint.setColor(kit.WHITE);
    f.draw("one  two");
    expect(f.counts.builds).toBe(8);
    expect(f.draw()).toEqual(initial);
    expect(f.counts.builds).toBe(8);
    for (const width of [NaN, Infinity, -1])
      expect(() => f.draw("one two", style, width)).toThrow("width");
    expect(() => f.draw("one two", { ...style, size: NaN })).toThrow("size");
    expect(() => f.draw("one two", { ...style, lineHeight: NaN })).toThrow("line height");
    expect(f.counts.builds).toBe(8);
  } finally {
    f.dispose();
  }
});

test("paint keys separate raw text delimiters and observe mutated typography", () => {
  const f = fixture();
  try {
    const values = ["a\0b", "a\\u0000b", 'a"b', 'a\\"b', "1|200|1,1,1,1|{}", "a\nb"];
    for (const value of values) f.draw(value);
    expect(f.counts.builds).toBe(values.length);
    for (const value of values) f.draw(value);
    expect(f.counts.builds).toBe(values.length);
    const mutable = { ...style, size: 20 };
    f.draw("mutable", mutable);
    mutable.size = 24;
    f.draw("mutable", mutable);
    expect(f.counts.builds).toBe(values.length + 2);
  } finally {
    f.dispose();
  }
});

test("non-finite typography cannot retain a draw or bypass validation", () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    const variants: ParagraphTypography[] = [
      { ...style, size: value },
      { ...style, size: { unit: "px", value } },
      { ...style, lineHeight: value },
      { ...style, lineHeight: { unit: "px", value } },
      { ...style, letterSpacing: value },
      { ...style, weight: value },
      { ...style, resolvedTextShadow: new Float32Array([value, 0, 0, 1]) },
      ...["offsetX", "offsetY", "blur"].map((field) => ({
        ...style,
        textShadow: {
          offsetX: 1,
          offsetY: 1,
          blur: 1,
          color: { token: "window" as const },
          [field]: value,
        },
        resolvedTextShadow: new Float32Array([0, 0, 0, 1]),
      })),
    ];
    for (const typography of variants) {
      const f = fixture();
      try {
        const attempt = () => {
          try {
            return f.draw("invalid", typography);
          } catch (error) {
            return String(error);
          }
        };
        const first = attempt();
        const builds = f.counts.builds;
        expect(attempt()).toEqual(first);
        expect(f.counts.builds).toBe(builds * 2);
        expect(f.counts.deleted).toBe(f.counts.builds);
      } finally {
        f.dispose();
      }
    }
  }
});

test("non-finite paint components never retain paragraphs", () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    for (let component = 0; component < 4; component++) {
      const f = fixture();
      try {
        const color = new Float32Array([1, 1, 1, 1]);
        color[component] = value;
        // Preserve the input rather than letting SkPaint normalize it first.
        f.paint.getColor = () => color;
        f.draw();
        f.draw();
        expect(f.counts.builds).toBe(2);
        expect(f.counts.deleted).toBe(2);
      } finally {
        f.dispose();
      }
    }
  }
});

test("paint cache evicts the least recently borrowed paragraph at its handle bound", () => {
  const f = fixture();
  try {
    for (let i = 0; i < 256; i++) f.draw(String(i));
    expect(f.text.resourceCount).toBe(257);
    f.draw("0");
    f.draw("256");
    f.draw("0");
    expect(f.counts.builds).toBe(257);
    expect(f.counts.deleted).toBe(1);
    f.draw("1");
    expect(f.counts.builds).toBe(258);
    expect(f.counts.deleted).toBe(2);
    expect(f.text.resourceCount).toBe(257);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(258);
});

test("a counted frame keeps the working set of the current and previous frame", () => {
  const f = fixture();
  try {
    // More distinct texts than the soft bound, drawn every frame (a
    // spreadsheet's visible cells): none is reshaped after the first frame.
    const frame = (prefix: string) => {
      f.text.beginFrame();
      for (let i = 0; i < 400; i++) f.draw(prefix + String(i));
    };
    frame("a");
    expect(f.counts.builds).toBe(400);
    frame("a");
    frame("a");
    expect(f.counts.builds).toBe(400);
    expect(f.counts.deleted).toBe(0);
    // A new working set may evict only what the previous frames drew.
    frame("b");
    expect(f.counts.builds).toBe(800);
    expect(f.counts.deleted).toBe(0);
    frame("c");
    expect(f.counts.builds).toBe(1200);
    expect(f.counts.deleted).toBe(400);
    expect(f.text.resourceCount).toBe(801);
  } finally {
    f.dispose();
  }
});

test("a counted frame still evicts past the hard retained text bound", () => {
  const f = fixture();
  try {
    const ellipsis = { ...style, ellipsis: true };
    f.text.beginFrame();
    // Each entry costs about 60k code units (text plus key): the hard bound
    // of 1M holds seventeen, even when all are in the frame's working set.
    for (let i = 0; i < 20; i++) f.draw("a".repeat(30_000) + String(i), ellipsis);
    expect(f.counts.builds).toBe(20);
    expect(f.counts.deleted).toBe(3);
    expect(f.text.resourceCount).toBe(18);
  } finally {
    f.dispose();
  }
});

test("retained text/key budget evicts large entries and leaves oversized input transient", () => {
  const f = fixture();
  try {
    const ellipsis = { ...style, ellipsis: true };
    for (let i = 0; i < 7; i++) f.draw("a".repeat(6000) + String(i), ellipsis);
    expect(f.counts).toEqual({ builds: 7, layouts: 14, deleted: 2 });
    expect(f.text.resourceCount).toBe(6);
    for (let i = 0; i < 2; i++) f.draw("a".repeat(40_000), ellipsis);
    expect(f.counts).toEqual({ builds: 9, layouts: 18, deleted: 4 });
    expect(f.text.resourceCount).toBe(6);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(9);
});

test("recursive painting borrows exclusively and replaces only the completed inner paragraph", () => {
  const f = fixture();
  try {
    f.draw();
    const canvas = intercept(f.canvas, (paragraph, x, y) => {
      expect(f.deleted.has(paragraph)).toBe(false);
      f.draw();
      expect(f.deleted.has(paragraph)).toBe(false);
      f.canvas.drawParagraph(paragraph, x, y);
    });
    f.draw("one two", style, 200, canvas);
    expect(f.counts).toEqual({ builds: 2, layouts: 4, deleted: 1 });
    f.draw();
    expect(f.counts.builds).toBe(2);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(2);
});

test("disposal during painting releases the borrowed paragraph only after paint returns", () => {
  const f = fixture();
  try {
    f.draw();
    f.draw("other");
    const canvas = intercept(f.canvas, (paragraph, x, y) => {
      f.text.dispose();
      expect(f.counts.deleted).toBe(1);
      expect(f.deleted.has(paragraph)).toBe(false);
      f.canvas.drawParagraph(paragraph, x, y);
    });
    f.draw("one two", style, 200, canvas);
    expect(f.counts.deleted).toBe(2);
    expect(f.text.resourceCount).toBe(0);
    expect(() => f.draw()).toThrow("disposed");
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(2);
});

test("paint failure deletes a new paragraph and safely returns an existing borrowed one", () => {
  const f = fixture();
  const failed = intercept(f.canvas, () => {
    throw new Error("paint failed");
  });
  try {
    expect(() => f.draw("one two", style, 200, failed)).toThrow("paint failed");
    expect(f.counts).toEqual({ builds: 1, layouts: 2, deleted: 1 });
    expect(f.text.resourceCount).toBe(1);
    f.draw();
    expect(() => f.draw("one two", style, 200, failed)).toThrow("paint failed");
    f.draw();
    expect(f.counts).toEqual({ builds: 2, layouts: 4, deleted: 1 });
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(2);
});

test("styled paint remains live for range colors and placeholder callbacks", () => {
  const f = fixture();
  const value = "\ufffc ok";
  const styled = {
    state: {
      text: value,
      ranges: [
        { start: 0, end: 1, format: {}, icon: "warning" },
        { start: 2, end: 4, format: { foreground: { token: "foreground" as const, opacity: 1 } } },
      ],
      links: [],
    },
  };
  let icons = 0;
  let color = kit.WHITE;
  const services = {
    color: () => color,
    icon: () => {
      icons++;
    },
  };
  try {
    f.canvas.clear(kit.BLACK);
    f.text.draw(f.canvas, value, style, 0, 0, 200, f.paint, styled, services);
    const before = f.pixels();
    color = kit.Color4f(1, 0, 0, 1);
    f.canvas.clear(kit.BLACK);
    f.text.draw(f.canvas, value, style, 0, 0, 200, f.paint, styled, services);
    expect(f.pixels()).not.toEqual(before);
    expect(icons).toBe(2);
    expect(f.counts).toEqual({ builds: 2, layouts: 4, deleted: 2 });
    expect(f.text.resourceCount).toBe(1);
  } finally {
    f.dispose();
  }
});

test("cached fallback arrows and variable weights preserve cold metrics and raster bytes", () => {
  const fonts: LoadedCoreFonts = {
    faces: Object.fromEntries(
      Object.values(CORE_FONT_FACES).map((font) => [
        font.id,
        new Uint8Array(readFileSync(new URL(`../../../${font.path}`, import.meta.url))).buffer,
      ]),
    ),
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map((font) => font.id)]),
    ),
  };
  const f = fixture(fonts);
  try {
    const renders = [];
    for (const spec of [
      { value: "▸", style: { family: "ui", size: 14, nowrap: true } },
      { value: "Hello -> 123", style: { family: "mono", size: 14, weight: 400 } },
      { value: "Hello -> 123", style: { family: "mono", size: 14, weight: 700 } },
    ] as const) {
      f.canvas.clear(kit.BLACK);
      const metrics = f.draw(spec.value, spec.style);
      const pixels = f.pixels();
      f.canvas.clear(kit.BLACK);
      expect(f.draw(spec.value, spec.style)).toEqual(metrics);
      expect(f.pixels()).toEqual(pixels);
      renders.push({ metrics, pixels });
    }
    expect(renders[1].metrics.width).toBe(renders[2].metrics.width);
    expect(renders[1].pixels).not.toEqual(renders[2].pixels);
    expect(f.counts).toEqual({ builds: 3, layouts: 6, deleted: 0 });
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(3);
});

function caught(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("Expected an injected failure");
}

test("replacement deletion failure releases the borrowed hit and preserves every failure", () => {
  const f = fixture();
  const paintError = new Error("paint failed after reentry");
  const replacementError = new Error("replacement released then threw");
  const borrowedError = new Error("borrowed paragraph released then threw");
  try {
    f.draw();
    f.failures.set(f.paragraphs[0], borrowedError);
    const canvas = intercept(f.canvas, (paragraph, x, y) => {
      f.draw();
      f.failures.set(f.paragraphs[1], replacementError);
      f.canvas.drawParagraph(paragraph, x, y);
      throw paintError;
    });
    const failure = caught(() => f.draw("one two", style, 200, canvas));
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([
      paintError,
      replacementError,
      borrowedError,
    ]);
    expect(f.counts.deleted).toBe(2);
    expect(f.text.resourceCount).toBe(1);
    f.draw();
    expect(f.counts.builds).toBe(3);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(3);
  expect(f.cleanup.providers).toBe(1);
});

test("eviction deletion failure cannot orphan an active cache hit", () => {
  const f = fixture();
  const evictionError = new Error("evicted paragraph released then threw");
  try {
    f.draw();
    const canvas = intercept(f.canvas, (paragraph, x, y) => {
      for (let i = 0; i < 256; i++) f.draw(String(i));
      f.failures.set(f.paragraphs[1], evictionError);
      f.canvas.drawParagraph(paragraph, x, y);
    });
    expect(caught(() => f.draw("one two", style, 200, canvas))).toBe(evictionError);
    expect(f.counts).toEqual({ builds: 257, layouts: 514, deleted: 2 });
    expect(f.deleted.has(f.paragraphs[0])).toBe(true);
    expect(f.text.resourceCount).toBe(256); // Provider and 255 untouched entries.
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(257);
  expect(f.cleanup.providers).toBe(1);
});

test("disposal attempts every paragraph and the font owner despite delete failures", () => {
  const f = fixture();
  const first = new Error("first paragraph released then threw");
  const fontError = new Error("font provider released then threw");
  try {
    for (const value of ["one", "two", "three"]) f.draw(value);
    f.failures.set(f.paragraphs[0], first);
    f.failures.set(f.paragraphs[1], undefined); // A thrown undefined must also be preserved.
    f.failures.set(f.providers[0], fontError);
    const failure = caught(() => {
      f.text.dispose();
    });
    expect(failure).toBeInstanceOf(AggregateError);
    const errors = (failure as AggregateError).errors;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeInstanceOf(AggregateError);
    expect((errors[0] as AggregateError).errors).toEqual([first, undefined]);
    expect(errors[1]).toBe(fontError);
    expect(f.counts.deleted).toBe(3);
    expect(f.cleanup.providers).toBe(1);
    expect(f.cleanup.collections).toBe(1);
    expect(f.text.resourceCount).toBe(0);
    f.text.dispose();
    expect(f.counts.deleted).toBe(3);
    expect(f.cleanup.providers).toBe(1);
    expect(f.cleanup.collections).toBe(1);
  } finally {
    f.dispose();
  }
});

test("new paragraph failure preserves paint and both native cleanup failures", () => {
  const f = fixture();
  const paintError = new Error("new paint failed");
  const paragraphError = new Error("new paragraph released then threw");
  const builderError = new Error("builder released then threw");
  try {
    const canvas = intercept(f.canvas, (paragraph) => {
      f.failures.set(paragraph, paragraphError);
      f.failures.set(f.builders[0], builderError);
      throw paintError;
    });
    const failure = caught(() => f.draw("one two", style, 200, canvas));
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([paintError, paragraphError, builderError]);
    expect(f.counts.deleted).toBe(1);
    expect(f.cleanup.builders).toBe(1);
    expect(f.text.resourceCount).toBe(1);
    f.draw();
    expect(f.counts.builds).toBe(2);
  } finally {
    f.dispose();
  }
  expect(f.counts.deleted).toBe(2);
  expect(f.cleanup.providers).toBe(1);
});

// A fresh SkParagraph font collection per build drops Skia's typeface and
// shaping caches, and made every new paragraph cost ~1 ms (#1557).
test("every paragraph shares one font collection, released with its provider", () => {
  const f = fixture();
  try {
    for (const value of ["one", "two", "three"]) f.draw(value);
    f.text.measure("four", style, 80);
    expect(f.counts.builds).toBe(4);
    expect(f.collections).toHaveLength(1);
    expect(f.built).toHaveLength(4);
    expect(f.built.every((collection) => collection === f.collections[0])).toBe(true);
    expect(f.cleanup.collections).toBe(0);
  } finally {
    f.dispose();
  }
  expect(f.cleanup.collections).toBe(1);
  expect(f.cleanup.providers).toBe(1);
});

test("a registered fallback face retires the collection that predates it", async () => {
  const f = fixture();
  try {
    f.draw("before");
    expect(f.collections).toHaveLength(1);
    await f.text.registerFallbackFont("fallback-test", face.slice(0));
    expect(f.cleanup.collections).toBe(1);
    f.draw("after");
    expect(f.collections).toHaveLength(2);
    expect(f.built.at(-1)).toBe(f.collections[1]);
  } finally {
    f.dispose();
  }
  expect(f.cleanup.collections).toBe(2);
});

test("a collection release failure still releases the provider, and both failures surface", () => {
  const f = fixture();
  const collectionError = new Error("collection released then threw");
  const providerError = new Error("provider released then threw");
  try {
    f.draw();
    f.failures.set(f.collections[0], collectionError);
    f.failures.set(f.providers[0], providerError);
    const failure = caught(() => {
      f.text.dispose();
    });
    expect(f.cleanup).toMatchObject({ collections: 1, providers: 1 });
    const flat = (error: unknown): unknown[] =>
      error instanceof AggregateError ? error.errors.flatMap(flat) : [error];
    expect(flat(failure)).toEqual([collectionError, providerError]);
  } finally {
    f.dispose();
  }
});

test("measurement reuses each width and invalidates for text, style and font changes", async () => {
  const f = fixture();
  try {
    const a = f.text.measure("one two", style, 40);
    f.text.measure("one two", style, 200);
    const builds = f.counts.builds;
    for (let i = 0; i < 4; i++) {
      expect(f.text.measure("one two", { ...style }, 40)).toEqual(a);
      f.text.measure("one two", style, 200);
    }
    expect(f.counts.builds).toBe(builds);
    f.text.measure("one TWO", style, 40);
    f.text.measure("one two", { ...style, size: 30 }, 40);
    expect(f.counts.builds).toBe(builds + 2);
    await f.text.registerFallbackFont("new-face", face.slice(0));
    f.text.measure("one two", style, 40);
    expect(f.counts.builds).toBe(builds + 3);
  } finally {
    f.dispose();
  }
});

test("invisible missing controls do not rebuild a paragraph, but visible missing glyphs do", () => {
  const id = CORE_FONT_FACES.krypton.id;
  const fonts = { faces: { [id]: face }, stacks: { ui: [id] } };
  const invisible = fixture(fonts, [0x200d, 0xfe0f]);
  const visible = fixture(fonts, [0, 0x7f, 0xad, 0x600, 0x6dd, 0x70f, 0x8e2, 0x110bd, 0x1f600]);
  try {
    invisible.text.measure("abc", style, 100);
    visible.text.measure("abc", style, 100);
    expect(invisible.counts.builds).toBe(1);
    expect(visible.counts.builds).toBe(2);
  } finally {
    invisible.dispose();
    visible.dispose();
  }
});

test.each([0, 0x7f, 0x85, 0xad, 0x600, 0x605, 0x6dd, 0x70f, 0x8e2, 0x110bd])(
  "missing U+%x retains the visible fallback path",
  (point) => {
    const id = CORE_FONT_FACES.krypton.id;
    const f = fixture({ faces: { [id]: face }, stacks: { ui: [id] } }, [point]);
    try {
      f.text.measure("abc", style, 100);
      expect(f.counts.builds).toBe(2);
    } finally {
      f.dispose();
    }
  },
);
