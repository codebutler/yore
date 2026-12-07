import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { richBlockFlow } from "./rich-block-flow.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { RichDocumentSource } from "./rich-document-source.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type {
  Canvas,
  Paragraph,
  ParagraphBuilder,
  TypefaceFontProvider,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaParagraphText, type ParagraphRangeState } from "./skia-paragraph.ts";
import { SkiaEditorParagraphs } from "./skia-editor-paragraphs.ts";
import { SkiaRichParagraph, SkiaRichParagraphCache } from "./skia-rich-paragraph.ts";
import { SkiaRichDocument } from "./skia-rich-document.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import { singleFaceFontAssets } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const makeText = () => {
  const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }));
  return { fonts, text: new SkiaParagraphText(kit, fonts) };
};

test("rich document keeps empty paragraph identity and maps geometry across gaps", async () => {
  const { fonts, text } = makeText();
  const host = { editingLayoutAsync: text.editingLayoutAsync.bind(text) };
  const plans = ["  alpha  ", "", "beta gamma delta epsilon"].map((source) => ({
    source,
    style: { family: "ui", size: 20, lineHeight: 1.2 } as const,
    color: kit.BLACK,
    ranges: [],
    whitespace: "normal" as const,
    gapBefore: 12,
    insetLeft: 8,
    insetRight: 8,
  }));
  const layout = await SkiaRichDocument.prepare(
    host,
    plans,
    100,
    null,
    new AbortController().signal,
  );
  const paragraphs = await Promise.all(
    plans.map((plan) =>
      SkiaRichParagraph.prepare(
        host,
        plan.source,
        plan.style,
        84,
        kit.BLACK,
        [],
        null,
        new AbortController().signal,
      ),
    ),
  );
  try {
    let top = 0;
    for (let block = 0; block < paragraphs.length; block++) {
      const paragraph = paragraphs[block];
      top += 12;
      const offset = block === 0 ? 2 : 0;
      const caret = paragraph.caret(offset);
      const box = layout.caret({ block, offset });
      expect(box).toEqual({
        ...caret,
        left: 8 + caret.left,
        top: top + caret.top,
        right: 8 + caret.left + caret.width,
        bottom: top + caret.top + caret.height,
      });
      expect(layout.hit(box.left, box.top + box.height / 2)).toEqual({ block, offset });
      top += paragraph.height;
    }
    expect(layout.height).toBe(top);
    const a = { block: 0, offset: 2 },
      b = { block: 2, offset: 4 };
    const rectangles = layout.ranges(a, b);
    expect(rectangles).toEqual(layout.ranges(b, a));
    expect(rectangles).toContainEqual(layout.caret({ block: 1, offset: 0 }));
    expect(layout.ranges(b, b)).toEqual([]);
    expect(() => layout.hit(NaN, 0)).toThrow(RangeError);
    expect(() => layout.caret({ block: 3, offset: 0 })).toThrow(RangeError);
    const overflow = await SkiaRichDocument.prepare(
      host,
      [
        {
          ...plans[0],
          source: "long unwrapped paragraph ".repeat(10),
          style: { ...plans[0].style, nowrap: true },
        },
      ],
      100,
      null,
      new AbortController().signal,
    );
    try {
      expect(overflow.width).toBeGreaterThan(100);
    } finally {
      overflow.dispose();
    }
    layout.dispose();
    let retired: unknown;
    try {
      layout.caret(a);
    } catch (error) {
      retired = error;
    }
    try {
      layout.hit(0, 0);
    } catch (error) {
      expect(error).toBe(retired);
    }
  } finally {
    layout.dispose();
    for (const paragraph of paragraphs) paragraph.dispose();
    expect(text.resourceCount).toBe(0);
    text.dispose();
    fonts.dispose();
  }
});

test("rich paragraph geometry maps collapsed source boundaries through actual Skia shaping", async () => {
  const { fonts, text } = makeText();
  const style = { family: "ui", size: 20, lineHeight: 1.2 } as const;
  // Browser CanvasKit uses the real synchronous fallback behind the async API.
  const host = { editingLayoutAsync: text.editingLayoutAsync.bind(text) };
  const source = "  alpha \t beta  ";
  const rich = await SkiaRichParagraph.prepare(
    host,
    source,
    style,
    400,
    kit.BLACK,
    [],
    null,
    new AbortController().signal,
  );
  const reference = text.editingLayout("alpha beta", style, 400);
  try {
    expect(rich.height).toBeCloseTo(reference.height, 3);
    for (const [sourceAt, displayAt] of [
      [2, 0],
      [7, 5],
      [10, 6],
      [14, 10],
    ]) {
      expect(rich.caret(sourceAt)).toEqual(reference.caret(displayAt, 1));
    }
    const first = reference.caret(0);
    expect(rich.hit(first.left, first.top + first.height / 2)).toBe(2);
    expect(rich.ranges(8, 8)).toEqual([]);
    expect(rich.ranges(2, 14)).toEqual(reference.ranges(0, 10));
  } finally {
    rich.dispose();
    reference.dispose();
    expect(text.resourceCount).toBe(0);
    text.dispose();
    fonts.dispose();
  }
});

test("editor paragraph blocks preserve exact caret and hit geometry across block boundaries", () => {
  const { fonts, text } = makeText();
  const source =
    Array.from({ length: 270 }, (_, i) =>
      i % 17 === 0 ? "" : `line ${String(i)} alpha beta`,
    ).join("\n") + "\n";
  const ranges = [
    {
      start: source.indexOf("line 126"),
      end: source.indexOf("line 130"),
      format: { weight: "bold", italic: true },
    },
  ] as const;
  try {
    for (const nowrap of [true, false])
      for (const align of ["left", "center", "right"] as const) {
        const style = { family: "ui", size: 20, lineHeight: 1.2, nowrap, align } as const;
        const whole = text.editingLayout(source, style, 90, kit.BLACK, {
          state: { text: source + "\u200b", ranges, links: [] },
        });
        const blocks = new SkiaEditorParagraphs();
        try {
          blocks.update(
            source,
            ranges,
            "style",
            (value, ranges) =>
              text.editingLayout(value, style, 90, kit.BLACK, {
                state: { text: value + "\u200b", ranges, links: [] },
              }),
            align === "left",
          );
          expect(blocks.height).toBeCloseTo(whole.height, 3);
          expect(blocks.width).toBeCloseTo(whole.width, 3);
          const from = source.indexOf("line 125"),
            to = source.indexOf("line 132") + 5;
          const expectedRects = whole.ranges(from, to).filter((rect) => rect.width > 0);
          const actualRects = blocks.ranges(from, to).filter((rect) => rect.width > 0);
          expect(actualRects).toHaveLength(expectedRects.length);
          actualRects.forEach((rect, index) => {
            for (const key of ["left", "top", "width", "height"] as const)
              expect(rect[key]).toBeCloseTo(expectedRects[index][key], 3);
          });
          let offset = 0;
          for (const line of source.split("\n")) {
            for (const at of [offset, offset + line.length]) {
              const expected = whole.caret(at),
                actual = blocks.caret(at);
              expect(actual.top).toBeCloseTo(expected.top, 3);
              expect(actual.left).toBeCloseTo(expected.left, 3);
              expect(actual.height).toBeCloseTo(expected.height, 3);
              const y = expected.top + expected.height / 2;
              expect(blocks.hit(expected.left, y)).toBe(whole.hit(expected.left, y));
            }
            offset += line.length + 1;
          }
        } finally {
          blocks.dispose();
          whole.dispose();
        }
      }
  } finally {
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("break-word wraps long labels while retaining ordinary word and nowrap behavior", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(120, 160),
    "skia-paragraph.test.ts:242: expected kit.MakeSurface(120, 160)",
  );
  const style = { family: "ui", size: 20, lineHeight: 1 } as const;
  const breaking = { ...style, wordBreak: "break-word" } as const;
  try {
    const label = "abcdefghijklmnop";
    const natural = text.measure(label, style);
    expect(text.measure(label, style, 32).lines).toBe(1);
    const wrapped = text.measure(label, breaking, 32);
    expect(wrapped.lines).toBeGreaterThan(1);
    expect(wrapped.width).toBeLessThanOrEqual(32.001);
    expect(wrapped.maxContentWidth).toBe(natural.maxContentWidth);
    expect(wrapped.minContentWidth).toBeGreaterThan(0);
    expect(wrapped.minContentWidth).toBeLessThan(32);
    expect(text.draw(surface.getCanvas(), label, breaking, 0, 0, 32, kit.WHITE)).toEqual(wrapped);
    expect(text.measure("alpha beta", breaking, 48).lines).toBe(2);
    const nowrap = text.measure(label, { ...breaking, nowrap: true }, 32);
    expect(nowrap.lines).toBe(1);
    expect(nowrap.minContentWidth).toBe(natural.maxContentWidth);
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("unwrapped editing aligns short text within the available width", () => {
  const { fonts, text } = makeText();
  try {
    for (const align of ["center", "right"] as const) {
      const shape = text.editingLayout(
        "short",
        { family: "ui", size: 20, nowrap: true, align },
        400,
      );
      try {
        expect(shape.caret(0).left).toBeCloseTo(
          (400 - shape.width) / (align === "center" ? 2 : 1),
          3,
        );
        expect(shape.hit(shape.caret(0).left, shape.caret(0).height / 2)).toBe(0);
      } finally {
        shape.dispose();
      }
    }
  } finally {
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("native paragraph measures distinct intrinsic widths and width-dependent lines", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(120, 100),
    "skia-paragraph.test.ts:296: expected kit.MakeSurface(120, 100)",
  );
  const style = { family: "ui", size: 20, lineHeight: 1 } as const;
  try {
    const natural = text.measure("alpha beta", style);
    expect(natural.maxContentWidth).toBeCloseTo(80, 3);
    expect(natural.minContentWidth).toBeCloseTo(40, 3);
    expect(natural.lines).toBe(1);
    const wrapped = text.measure("alpha beta", style, 48);
    expect(wrapped.lines).toBe(2);
    expect(wrapped.height).toBe(40);
    expect(wrapped.width).toBeCloseTo(40, 3);
    surface.getCanvas().clear(kit.BLACK);
    expect(text.draw(surface.getCanvas(), "alpha beta", style, 0, 0, 48, kit.WHITE)).toEqual(
      wrapped,
    );
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 120,
          height: 100,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paragraph.test.ts:313: expected image.readPixels(0, 0, { width: 120, height: 100, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      );
      for (const row of [0, 1]) {
        let ink = 0;
        for (let y = row * 20; y < (row + 1) * 20; y++)
          for (let x = 0; x < 48; x++) if (pixels[(y * 120 + x) * 4] > 0) ink++;
        expect(ink).toBeGreaterThan(10);
      }
    } finally {
      image.delete();
    }
    expect(text.measure(" alpha\t beta\n", style)).toEqual(natural);
    const nowrap = text.measure("alpha beta", { ...style, nowrap: true }, 48);
    expect(nowrap.lines).toBe(1);
    expect(nowrap.minContentWidth).toBe(nowrap.maxContentWidth);
    expect(text.measure("alpha\u00a0beta", style).minContentWidth).toBeCloseTo(80, 3);
    for (let i = 0; i < 10; i++) {
      text.measure("alpha beta", style, i % 2 ? 48 : 100);
      expect(text.resourceCount).toBe(1); // Only the earlier paint paragraph is retained.
    }
  } finally {
    text.dispose();
    fonts.dispose();
    surface.dispose();
  }
  expect(text.resourceCount).toBe(0);
  expect(() => text.measure("late", style)).toThrow("disposed");
});

test("native paragraph paints a resolved text shadow behind transparent labels", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(80, 40),
    "skia-paragraph.test.ts:349: expected kit.MakeSurface(80, 40)",
  );
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.BLACK);
    text.draw(
      canvas,
      "Home",
      {
        family: "ui",
        size: 20,
        lineHeight: 1,
        textShadow: {
          color: { token: "button", opacity: 1 },
          offsetX: 2,
          offsetY: 2,
          blur: 0.6,
        },
        resolvedTextShadow: kit.WHITE,
      },
      0,
      0,
      80,
      kit.BLACK,
    );
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 80,
          height: 40,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paragraph.test.ts:375: expected image.readPixels(0, 0, { width: 80, height: 40, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
      );
      expect(pixels.some((channel) => channel > 0 && channel < 255)).toBe(true);
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("an unresolved themed text shadow fails by name", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(80, 40),
    "skia-paragraph.test.ts:395: expected kit.MakeSurface(80, 40)",
  );
  try {
    // Layout runs before theme resolution. It must retain the label's metrics.
    expect(
      text.measure("Home", {
        family: "ui",
        size: 20,
        textShadow: { color: { token: "accent", opacity: 1 }, offsetX: 2, offsetY: 2, blur: 1 },
      }).width,
    ).toBeGreaterThan(0);
    expect(() =>
      text.draw(
        surface.getCanvas(),
        "Home",
        {
          family: "ui",
          size: 20,
          textShadow: { color: { token: "accent", opacity: 1 }, offsetX: 2, offsetY: 2, blur: 1 },
        },
        0,
        0,
        80,
        kit.BLACK,
      ),
    ).toThrow("textShadow");
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("painted paragraph rejects a textShadow it cannot realize", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(80, 40),
    "skia-paragraph.test.ts:429: expected kit.MakeSurface(80, 40)",
  );
  const paint = new kit.Paint();
  try {
    expect(() =>
      text.drawPainted(
        surface.getCanvas(),
        "Home",
        {
          family: "ui",
          size: 20,
          textShadow: { color: { token: "accent", opacity: 1 }, offsetX: 2, offsetY: 2, blur: 1 },
          resolvedTextShadow: kit.RED,
        },
        0,
        0,
        80,
        { paint, everyRun: true },
      ),
    ).toThrow("textShadow");
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("prepared raster refuses a textShadow without a paint-time color", () => {
  const { fonts, text } = makeText();
  try {
    expect(() =>
      text.preparePaint(
        "Home",
        {
          family: "ui",
          size: 20,
          textShadow: { color: { token: "accent", opacity: 1 }, offsetX: 2, offsetY: 2, blur: 1 },
        },
        80,
        kit.BLACK,
      ),
    ).toThrow("textShadow");
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("plain and bold styled text repaint a themed shadow in its current color", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(100, 40),
    "skia-paragraph.test.ts:479: expected kit.MakeSurface(100, 40)",
  );
  const value = "Home";
  const typography = {
    family: "ui" as const,
    size: 20,
    lineHeight: 1,
    textShadow: {
      color: { token: "accent", opacity: 1 },
      offsetX: 4,
      offsetY: 2,
      blur: 0,
    },
  };
  const countTint = (red: boolean, styled: boolean): number => {
    const canvas = surface.getCanvas();
    canvas.clear(kit.BLACK);
    text.draw(
      canvas,
      value,
      { ...typography, resolvedTextShadow: red ? kit.RED : kit.BLUE },
      0,
      0,
      100,
      kit.WHITE,
      styled
        ? {
            state: {
              text: value,
              ranges: [{ start: 0, end: 4, format: { weight: "bold" } }],
              links: [],
            },
          }
        : null,
    );
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 100,
          height: 40,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paragraph.test.ts:515: expected image.readPixels(0, 0, { width: 100, height: 40, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
      let tinted = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (
          red
            ? requireFixture(pixels[i], "expected red pixel") >
              requireFixture(pixels[i + 2], "expected blue pixel") + 80
            : requireFixture(pixels[i + 2], "expected blue pixel") >
              requireFixture(pixels[i], "expected red pixel") + 80
        )
          tinted++;
      return tinted;
    } finally {
      image.delete();
    }
  };
  try {
    expect(countTint(true, false)).toBeGreaterThan(5);
    expect(countTint(false, false)).toBeGreaterThan(5);
    expect(countTint(true, true)).toBeGreaterThan(5);
    expect(countTint(false, true)).toBeGreaterThan(5);
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("paragraph failures release transient native handles", () => {
  const { fonts, text } = makeText();
  try {
    expect(text.measure("🙂", { family: "ui", size: 20 }).lines).toBe(1);
    expect(text.resourceCount).toBe(0);
    expect(() => text.measure("text", { family: "display", size: 20 })).toThrow("not registered");
    expect(() => text.measure("text", { size: 20 }, -1)).toThrow("width");
    expect(text.measure("ok", { size: 20 }).lines).toBe(1);
  } finally {
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("CSS normal wrapping overflows a word wider than the line instead of splitting it", () => {
  const { fonts, text } = makeText();
  try {
    // "alpha" is 40px and "alpha beta" 80px at this size.
    const normal = text.measure("alpha beta", { size: 20 }, 10);
    expect(normal.lines).toBe(2);
    expect(normal.width).toBeCloseTo(40, 4);
    expect(normal.minContentWidth).toBeCloseTo(40, 4);
    const unbroken = text.measure("supercalifragilistic", { size: 20 }, 10);
    expect(unbroken.lines).toBe(1);
    expect(unbroken.width).toBeGreaterThan(10);
    // break-word keeps SkParagraph's emergency breaks inside the line.
    const emergency = text.measure("alpha beta", { size: 20, wordBreak: "break-word" }, 10);
    expect(emergency.lines).toBeGreaterThan(2);
    expect(emergency.width).toBeLessThanOrEqual(10.001);
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("provider setup failure releases its native handle", () => {
  const sample = kit.TypefaceFontProvider.Make();
  const prototype = Object.getPrototypeOf(sample) as Pick<
    TypefaceFontProvider,
    "delete" | "registerFont"
  >;
  sample.delete();
  const originalDelete = prototype.delete;
  const originalRegisterFont = prototype.registerFont;
  let deletes = 0;
  prototype.delete = function () {
    deletes++;
    originalDelete.call(this);
  };
  prototype.registerFont = function () {
    throw new Error("injected provider registration failure");
  };
  try {
    expect(() => new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }))).toThrow(
      "injected provider registration failure",
    );
    expect(deletes).toBe(1);
  } finally {
    prototype.registerFont = originalRegisterFont;
    prototype.delete = originalDelete;
  }
});

test("layout and paint failures release transient paragraphs and permit recovery", () => {
  const provider = kit.TypefaceFontProvider.Make();
  provider.registerFont(face, "ui");
  const builder = kit.ParagraphBuilder.MakeFromFontProvider(
    new kit.ParagraphStyle({ textStyle: { fontFamilies: ["ui"], fontSize: 20 } }),
    provider,
  );
  builder.addText("sample");
  const sampleParagraph = builder.build();
  const builderPrototype = Object.getPrototypeOf(builder) as Pick<
    ParagraphBuilder,
    "addText" | "build" | "delete"
  >;
  const paragraphPrototype = Object.getPrototypeOf(sampleParagraph) as Pick<
    Paragraph,
    "delete" | "layout"
  >;
  const surface = requireFixture(
    kit.MakeSurface(100, 40),
    "skia-paragraph.test.ts:624: expected kit.MakeSurface(100, 40)",
  );
  const canvasPrototype = Object.getPrototypeOf(surface.getCanvas()) as Pick<
    Canvas,
    "drawParagraph"
  >;
  const originalLayout = paragraphPrototype.layout;
  const originalParagraphDelete = paragraphPrototype.delete;
  const originalAddText = builderPrototype.addText;
  const originalBuild = builderPrototype.build;
  const originalBuilderDelete = builderPrototype.delete;
  const originalDrawParagraph = canvasPrototype.drawParagraph;
  const { fonts, text } = makeText();
  let builderDeletes = 0;
  let paragraphDeletes = 0;
  try {
    builderPrototype.delete = function () {
      builderDeletes++;
      originalBuilderDelete.call(this);
    };
    paragraphPrototype.delete = function () {
      paragraphDeletes++;
      originalParagraphDelete.call(this);
    };
    builderPrototype.addText = function () {
      throw new Error("injected paragraph addText failure");
    };
    expect(() => text.measure("sample", { size: 20 })).toThrow(
      "injected paragraph addText failure",
    );
    expect(builderDeletes).toBe(1);
    expect(paragraphDeletes).toBe(0);
    builderPrototype.addText = originalAddText;

    builderPrototype.build = function () {
      throw new Error("injected paragraph build failure");
    };
    expect(() => text.measure("sample", { size: 20 })).toThrow("injected paragraph build failure");
    expect(builderDeletes).toBe(2);
    expect(paragraphDeletes).toBe(0);
    builderPrototype.build = originalBuild;

    paragraphPrototype.layout = function () {
      throw new Error("injected paragraph layout failure");
    };
    expect(() => text.measure("sample", { size: 20 })).toThrow("injected paragraph layout failure");
    expect(text.resourceCount).toBe(0);
    expect(builderDeletes).toBe(3);
    expect(paragraphDeletes).toBe(1);
    paragraphPrototype.layout = originalLayout;
    expect(text.measure("sample", { size: 20 }).width).toBeGreaterThan(0);

    canvasPrototype.drawParagraph = function () {
      throw new Error("injected paragraph paint failure");
    };
    expect(() =>
      text.draw(surface.getCanvas(), "sample", { size: 20 }, 0, 0, 100, kit.BLACK),
    ).toThrow("injected paragraph paint failure");
    expect(text.resourceCount).toBe(0);
    expect(builderDeletes).toBe(5);
    expect(paragraphDeletes).toBe(3);
  } finally {
    builderPrototype.addText = originalAddText;
    builderPrototype.build = originalBuild;
    builderPrototype.delete = originalBuilderDelete;
    paragraphPrototype.layout = originalLayout;
    paragraphPrototype.delete = originalParagraphDelete;
    canvasPrototype.drawParagraph = originalDrawParagraph;
    text.dispose();
    fonts.dispose();
    sampleParagraph.delete();
    builder.delete();
    provider.delete();
    surface.dispose();
  }
});

test("repeat measurements reuse the shaped result without building a paragraph", () => {
  const provider = kit.TypefaceFontProvider.Make();
  const probe = kit.ParagraphBuilder.MakeFromFontProvider(
    new kit.ParagraphStyle({ textStyle: {} }),
    provider,
  );
  const builderPrototype = Object.getPrototypeOf(probe) as Pick<ParagraphBuilder, "build">;
  probe.delete();
  provider.delete();
  const originalBuild = builderPrototype.build;
  const { fonts, text } = makeText();
  let builds = 0;
  try {
    builderPrototype.build = function () {
      builds++;
      return originalBuild.call(this);
    };
    const style = { family: "ui", size: 20, lineHeight: 1 } as const;
    const natural = text.measure("alpha beta", style);
    expect(builds).toBe(1);
    expect(text.measure("alpha beta", { ...style })).toEqual(natural);
    expect(builds).toBe(1);
    // Width, text and typography are all part of the identity.
    expect(text.measure("alpha beta", style, 48).lines).toBe(2);
    expect(text.measure("alpha", style).maxContentWidth).toBeLessThan(natural.maxContentWidth);
    expect(text.measure("alpha beta", { ...style, size: 10 }).maxContentWidth).toBeLessThan(
      natural.maxContentWidth,
    );
    expect(builds).toBe(4);
    // The first paint shapes; later identical paints retain that native paragraph.
    const surface = requireFixture(
      kit.MakeSurface(120, 40),
      "skia-paragraph.test.ts:730: expected kit.MakeSurface(120, 40)",
    );
    try {
      text.draw(surface.getCanvas(), "alpha beta", style, 0, 0, 120, kit.BLACK);
      text.draw(surface.getCanvas(), "alpha beta", style, 8, 0, 120, kit.BLACK);
    } finally {
      surface.dispose();
    }
    expect(builds).toBe(5);
    expect(text.resourceCount).toBe(1);
  } finally {
    builderPrototype.build = originalBuild;
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("wrap bands shorten the lines beside a float and free the lines below it", () => {
  const { fonts, text } = makeText();
  // 8px a character, 20px a line: "word " is 40px.
  const style = { family: "ui", size: 20, lineHeight: 1 } as const;
  const value = Array.from({ length: 20 }, () => "word").join(" ");
  // A 100px float beside the first 40px of a 200px box.
  const wrap = [
    { top: 0, bottom: 40, left: 0, right: 100 },
    { top: 40, bottom: Infinity, left: 0, right: 0 },
  ];
  const surface = requireFixture(
    kit.MakeSurface(200, 200),
    "skia-paragraph.test.ts:757: expected kit.MakeSurface(200, 200)",
  );
  try {
    const plain = text.measure(value, style, 200);
    const wrapped = text.measure(value, style, 200, null, wrap);
    // Beside the float: two 100px lines of two words; then 200px lines of
    // four or five words.
    expect(wrapped.height).toBeGreaterThan(plain.height);
    expect(wrapped.height % 20).toBe(0);
    expect(text.measure(value, style, 200, null, [])).toEqual(plain);
    surface.getCanvas().clear(kit.BLACK);
    text.draw(surface.getCanvas(), value, style, 0, 0, 200, kit.WHITE, null, null, wrap);
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 200,
          height: 200,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-paragraph.test.ts:770: expected image.readPixels(0, 0, { width: 200, height: 200, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      );
      const ink = (x0: number, x1: number, y0: number, y1: number) => {
        let count = 0;
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) if (pixels[(y * 200 + x) * 4] > 0) count++;
        return count;
      };
      // Rows 1–2 stop short of the float; row 3 runs under it.
      expect(ink(0, 100, 0, 40)).toBeGreaterThan(20);
      expect(ink(104, 200, 0, 40)).toBe(0);
      expect(ink(104, 200, 40, 60)).toBeGreaterThan(20);
      // The lines after the cut start at the left edge (no leading space).
      expect(ink(0, 6, 40, 60)).toBeGreaterThan(0);
    } finally {
      image.delete();
    }
    // Hit testing follows the segments: the third line's first word.
    expect(text.wordAt(value, style, 200, null, 10, 50, wrap)).toBe("word");
    expect(text.wordAt(value, style, 200, null, 150, 10, wrap)).toBe("");
    expect(text.resourceCount).toBe(0);
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("a word wider than the room beside a float overflows into it, never throws", () => {
  const { fonts, text } = makeText();
  const style = { family: "ui", size: 20, lineHeight: 1 } as const;
  // A 240px word; the float leaves 100px of a 300px box.
  const value = `${"w".repeat(30)} and more words after it`;
  const wrap = [
    { top: 0, bottom: 40, left: 0, right: 200 },
    { top: 40, bottom: Infinity, left: 0, right: 0 },
  ];
  const surface = requireFixture(
    kit.MakeSurface(300, 100),
    "skia-paragraph.test.ts:812: expected kit.MakeSurface(300, 100)",
  );
  try {
    const metrics = text.measure(value, style, 300, null, wrap);
    expect(metrics.height).toBeGreaterThanOrEqual(40);
    expect(() =>
      text.draw(surface.getCanvas(), value, style, 0, 0, 300, kit.WHITE, null, null, wrap),
    ).not.toThrow();
    expect(text.wordAt(value, style, 300, null, 200, 10, wrap)).toBe("w".repeat(30));
    expect(text.resourceCount).toBe(0);
  } finally {
    surface.dispose();
    text.dispose();
    fonts.dispose();
  }
});

test("plain preformatted code preserves spaces and hard lines without wrapping", () => {
  const { fonts, text } = makeText();
  const style = { family: "ui", size: 20, lineHeight: 1, pre: true } as const;
  try {
    expect(text.measure("alpha  beta\n  gamma", style, 20).lines).toBe(2);
    expect(text.measure("alpha\r\nbeta", style)).toEqual(text.measure("alpha\nbeta", style));
    expect(text.measure("alpha  beta", style).maxContentWidth).toBeGreaterThan(
      text.measure("alpha beta", style).maxContentWidth,
    );
    const metrics = text.measure("alpha beta", style, 20);
    expect(metrics.minContentWidth).toBe(metrics.maxContentWidth);
    expect(metrics.lines).toBe(1);
    expect(text.measure("alpha\n", style).lines).toBe(2);
    // Leading spaces stay too (a code block's indentation).
    expect(text.measure("  gamma", style).width).toBe(56);
    // A tab reaches the next stop, eight spaces (64px) from the line start.
    expect(text.measure("alpha\tbeta", style).width).toBe(96);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("plain pre-wrap dialog messages preserve repeated spaces and explicit lines", () => {
  const { fonts, text } = makeText();
  const style = { family: "ui", size: 20, lineHeight: 1, preWrap: true } as const;
  try {
    expect(text.measure("alpha\nbeta", style).lines).toBe(2);
    expect(text.measure("alpha\r\nbeta", style)).toEqual(text.measure("alpha\nbeta", style));
    expect(text.measure("alpha  beta", style).maxContentWidth).toBeGreaterThan(
      text.measure("alpha beta", style).maxContentWidth,
    );
    expect(text.measure("alpha\n", style).lines).toBe(2);
    expect(text.measure("alpha beta", style, 48).lines).toBe(2);
    expect(text.measure("alpha\tbeta", style).width).toBe(96);
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("emergency breaking splits a word wider than the box at its edge", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(120, 200),
    "skia-paragraph.test.ts:872: expected kit.MakeSurface(120, 200)",
  );
  try {
    // 16 characters, 8px each: 128px of one word in a 32px box.
    const word = "abcdefghijklmnop";
    for (const breaking of [
      { wrapAnywhere: true },
      { wordBreak: "break-all" },
      { wordBreak: "break-word" },
    ] as const) {
      const style = { family: "ui", size: 20, lineHeight: 1, ...breaking } as const;
      const metrics = text.measure(word, style, 32);
      expect(metrics.lines).toBe(4);
      expect(metrics.width).toBe(32);
      expect(metrics.height).toBe(80);
      // Like overflow-wrap: anywhere, the breaks count toward min-content.
      expect(metrics.minContentWidth).toBe(8);
      expect(metrics.maxContentWidth).toBe(128);
      expect(text.draw(surface.getCanvas(), word, style, 0, 0, 32, kit.BLACK)).toEqual(metrics);
      // A word that fits still wraps at the space, and nowrap still holds.
      expect(text.measure("alpha beta", style, 48).width).toBe(40);
      expect(text.measure(word, { ...style, nowrap: true }, 32).lines).toBe(1);
    }
    // Wrapping inside a word applies within pre-wrap's preserved lines too.
    const log = text.measure("abcdefgh\nab", { size: 20, preWrap: true, wrapAnywhere: true }, 32);
    expect(log.lines).toBe(3);
  } finally {
    surface.delete();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("pre-line keeps line breaks, collapses spaces and drops them at the breaks", () => {
  const { fonts, text } = makeText();
  const style = { family: "ui", size: 20, lineHeight: 1, preLine: true } as const;
  try {
    const metrics = text.measure("  alpha   beta  \n   gamma\r\n\ndelta ", style);
    expect(metrics.lines).toBe(4);
    // "alpha beta": one space between, none before or after.
    expect(metrics.width).toBe(80);
    expect(text.measure("alpha\tbeta", style).width).toBe(80);
    // It wraps at the box edge, unlike pre.
    expect(text.measure("alpha beta\ngamma", style, 48).lines).toBe(3);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("styled preformatted text keeps spaces, breaks and tab stops across its ranges", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(300, 200),
    "skia-paragraph.test.ts:924: expected kit.MakeSurface(300, 200)",
  );
  const styled = (value: string, ranges: ParagraphRangeState[]) => ({
    state: { text: value, ranges, links: [] },
  });
  const bold = (start: number, end: number): ParagraphRangeState => ({
    start,
    end,
    format: { weight: "bold" },
  });
  try {
    const pre = { family: "ui", size: 20, lineHeight: 1, pre: true } as const;
    const value = "a  b\n  c";
    const metrics = text.measure(value, pre, undefined, styled(value, [bold(3, 4)]));
    expect(metrics.lines).toBe(2);
    expect(metrics.width).toBe(32);
    // pre-wrap wraps a styled line at the edge but keeps its hard break.
    const wrap = { ...pre, pre: false, preWrap: true } as const;
    const long = "alpha beta gamma\nx";
    expect(text.measure(long, wrap, 48, styled(long, [bold(6, 10)])).lines).toBe(4);
    // pre-line collapses inside and across ranges.
    const line = { ...pre, pre: false, preLine: true } as const;
    const loose = "  a   b \n c";
    const collapsed = text.measure(loose, line, undefined, styled(loose, [bold(3, 6)]));
    expect(collapsed).toMatchObject({ lines: 2, width: 24 });
    // A tab is a box reaching to its stop; an icon after it lands there.
    const tabbed = "a\t￼";
    const icons: number[] = [];
    text.draw(
      surface.getCanvas(),
      tabbed,
      pre,
      10,
      0,
      300,
      kit.BLACK,
      styled(tabbed, [{ start: 2, end: 3, format: {}, icon: "warning" }]),
      { color: () => kit.BLACK, icon: (_name, rect) => icons.push(rect.left) },
    );
    expect(icons).toEqual([74]);
    // Stops restart on every line; a tab already at a stop goes a whole one.
    const columns = text.measure("a\tb\nabcdefgh\tc", pre);
    expect(columns).toMatchObject({ lines: 2, width: 136 });
    expect(text.measure("abcdefg\tx", pre).width).toBe(72);
    expect(text.resourceCount).toBe(0);
  } finally {
    surface.delete();
    text.dispose();
    fonts.dispose();
  }
});

test("wordBreak break-all fills lines to the edge and preserves index mapping", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(kit.MakeSurface(120, 120), "expected kit.MakeSurface(120, 120)");
  const breakAll = { family: "ui", size: 20, lineHeight: 1, wordBreak: "break-all" } as const;
  const breakWord = { family: "ui", size: 20, lineHeight: 1, wordBreak: "break-word" } as const;
  try {
    // "a bcdef" (8px/char) in 48px: break-word moves "bcdef" whole (width 40),
    // while break-all fills line 1 with "a bcde" (width 48) and wraps "f".
    expect(text.measure("a bcdef", breakWord, 48)).toMatchObject({ lines: 2, width: 40 });
    expect(text.measure("a bcdef", breakAll, 48)).toMatchObject({
      lines: 2,
      width: 48,
      minContentWidth: 8,
      maxContentWidth: 56,
    });
    // "ab cdefg hi" in 48px: break-word needs 3 lines; break-all packs into 2 ("ab cde" / "fg hi").
    expect(text.measure("ab cdefg hi", breakWord, 48)).toMatchObject({ lines: 3, width: 40 });
    expect(text.measure("ab cdefg hi", breakAll, 48)).toMatchObject({ lines: 2, width: 48 });
    // Narrower than a single character still advances one cluster per line.
    expect(text.measure("ab", breakAll, 2)).toMatchObject({ lines: 2, width: 8 });
    // Index queries (offsetAt, wordAt, linkAt, preparePaint glyphs) stay in original index space.
    expect(text.offsetAt("a bcdef", breakAll, 48, null, 2, 30)).toBe(6);
    expect(text.offsetAt("a bcdef", breakAll, 48, null, 20, 30)).toBe(7);
    expect(text.wordAt("ab cdefg hi", breakAll, 48, null, 4, 30)).toBe("cdefg");
    const linked = {
      state: {
        text: "ab cdefg hi",
        ranges: [{ start: 3, end: 8, format: { underline: true }, link: 0 }],
        links: [{ href: "https://example.test" }],
      },
    };
    expect(text.linkAt("ab cdefg hi", breakAll, 48, linked, 28, 10)).toBe(0);
    expect(text.linkAt("ab cdefg hi", breakAll, 48, linked, 4, 30)).toBe(0);
    expect(text.linkAt("ab cdefg hi", breakAll, 48, linked, 28, 30)).toBeNull();

    const prepared = text.preparePaint("ab cdefg hi", breakAll, 48, kit.BLACK, linked);
    try {
      const lineTwo = prepared
        .glyphs({ left: 0, top: 21, width: 48, height: 18 })
        .map((g) => ({ from: g.from, to: g.to, link: g.link }));
      expect(lineTwo).toEqual([
        { from: 6, to: 7, link: 0 },
        { from: 7, to: 8, link: 0 },
        { from: 8, to: 9, link: null },
        { from: 9, to: 10, link: null },
        { from: 10, to: 11, link: null },
      ]);
    } finally {
      prepared.dispose();
    }

    // Selection highlight on line 2 works on both initial and cached draws.
    const highlight = kit.Color4f(0, 0, 1, 1);
    const canvas = surface.getCanvas();
    for (let pass = 0; pass < 2; pass++) {
      canvas.clear(kit.WHITE);
      text.draw(canvas, "a bcdef", breakAll, 0, 0, 48, kit.BLACK, null, null, null, false, {
        from: 6,
        to: 7,
        color: highlight,
      });
      const lineTwoSelected = Array.from(
        requireFixture(
          canvas.readPixels(4, 21, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "expected selected pixel on line 2",
        ),
      );
      expect(lineTwoSelected).toEqual([0, 0, 255, 255]);
    }
    // pre-wrap + break-all preserves hard breaks and fills wrapped lines.
    expect(text.measure("a bcdef\nxy", { ...breakAll, preWrap: true }, 48)).toMatchObject({
      lines: 3,
      width: 48,
    });
  } finally {
    surface.delete();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("wrapped pre-wrap and RTL lines measure tab stops from their own line start edge", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(kit.MakeSurface(300, 200), "expected kit.MakeSurface(300, 200)");
  const preWrap = { family: "ui", size: 20, lineHeight: 1, preWrap: true } as const;
  const preRtl = { family: "ui", size: 20, lineHeight: 1, pre: true, direction: "rtl" } as const;
  const preWrapRtl = {
    family: "ui",
    size: 20,
    lineHeight: 1,
    preWrap: true,
    direction: "rtl",
  } as const;
  try {
    // "alpha beta gamma\tdelta": unwrapped "alpha beta gamma" is 128px (exact 64px multiple),
    // so an unwrapped tab would be 64px and push "delta" to line 3 at width 112.
    // Wrapped at 112px, line 2 starts with "gamma" (40px) -> tab is 24px -> "delta" fits at x=64.
    const wrapped = text.measure("alpha beta gamma\tdelta", preWrap, 112);
    expect(wrapped).toMatchObject({ lines: 2, width: 104 });

    // An icon after the wrapped tab lands at the wrapped line's first tab stop (x = 64).
    const withIcon = "alpha beta gamma\t\uFFFC";
    const icons: { left: number; top: number }[] = [];
    text.draw(
      surface.getCanvas(),
      withIcon,
      preWrap,
      0,
      0,
      112,
      kit.BLACK,
      {
        state: {
          text: withIcon,
          ranges: [{ start: 17, end: 18, format: {}, icon: "info" }],
          links: [],
        },
      },
      {
        color: () => kit.BLACK,
        icon: (_name, rect) => icons.push({ left: rect.left, top: rect.top }),
      },
    );
    expect(icons).toHaveLength(1);
    expect(icons[0]?.left).toBe(64);
    expect(icons[0]?.top).toBeGreaterThanOrEqual(18);
    expect(icons[0]?.top).toBeLessThanOrEqual(22);

    // pre-wrap + break-all + tab computes the tab stop against the break-all wrapped line.
    expect(text.measure("alpha b\tc", { ...preWrap, wordBreak: "break-all" }, 72)).toMatchObject({
      lines: 1,
      width: 72,
    });
    expect(text.measure("a bcdefg\tx", { ...preWrap, wordBreak: "break-all" }, 72)).toMatchObject({
      lines: 2,
      width: 72,
    });

    // RTL unwrapped tabs measure from the right (start) edge:
    // 3 chars (24px) + tab (40px to 64px stop) + 2 chars (16px) = 80px.
    expect(text.measure("\u05D0\u05D1\u05D2\t\u05D3\u05D4", preRtl).width).toBe(80);
    // Leading tab in RTL starts at 0 from the right edge -> 64px + 16px = 80px.
    expect(text.measure("\t\u05D0\u05D1", preRtl).width).toBe(80);
    // Two tabs on one RTL line: 8 + 56 + 8 + 56 + 8 = 136px.
    expect(text.measure("\u05D0\t\u05D1\t\u05D2", preRtl).width).toBe(136);

    // RTL wrapped pre-wrap tab measures from the wrapped line's right edge:
    // Line 1: 5+1+4+1 chars -> 80px; Line 2: 3 chars (24px) + tab (40px) + 2 chars (16px) = 80px.
    const rtlWrapped = text.measure(
      "\u05D0\u05D1\u05D2\u05D3\u05D4 \u05D5\u05D6\u05D7\u05D8 \u05D9\u05DB\u05DC\t\u05DE\u05E0",
      preWrapRtl,
      96,
    );
    expect(rtlWrapped).toMatchObject({ lines: 2, width: 80 });
  } finally {
    surface.delete();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("lazy fixed-strut blocks match full shaped rows, carets and hits at fractional sizes", () => {
  const { fonts, text } = makeText();
  const source =
    Array.from({ length: 270 }, (_, i) => (i % 17 ? `line ${String(i)} alpha beta` : "")).join(
      "\n",
    ) + "\n";
  try {
    for (const size of [12, 14, 17]) {
      const style = { family: "ui", size, lineHeight: 1.4, nowrap: true } as const;
      const whole = text.editingLayout(source, style, 90, kit.BLACK);
      const blocks = new SkiaEditorParagraphs();
      const eager = new SkiaEditorParagraphs();
      let shaped = 0;
      try {
        blocks.update(
          source,
          [],
          "fixed",
          (value) => {
            shaped++;
            return text.editingLayout(value, style, 90, kit.BLACK);
          },
          true,
          true,
        );
        expect(shaped).toBe(1);
        expect(blocks.height).toBeCloseTo(whole.height, 2);
        eager.update(source, [], "fixed", (value) =>
          text.editingLayout(value, style, 90, kit.BLACK),
        );
        let offset = 0;
        for (const line of source.split("\n")) {
          const row = blocks.row(offset),
            expected = whole.caret(offset);
          expect(row.top).toBeCloseTo(expected.top, 2);
          expect(row.height).toBeCloseTo(expected.height, 2);
          for (const at of [offset, offset + line.length]) {
            const actual = blocks.caret(at),
              expected = eager.caret(at);
            expect(actual).toEqual(expected);
            expect(blocks.hit(expected.left, expected.top + expected.height / 2)).toBe(
              eager.hit(expected.left, expected.top + expected.height / 2),
            );
          }
          offset += line.length + 1;
        }
        expect(blocks.width).toBe(eager.width);
      } finally {
        blocks.dispose();
        eager.dispose();
        whole.dispose();
      }
    }
  } finally {
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("deferred wrapped blocks converge to eager Skia geometry after out-of-order visits", () => {
  const { fonts, text } = makeText();
  const source = Array.from(
    { length: 400 },
    (_, i) => `${String(i)}: alpha beta gamma delta epsilon`,
  ).join("\n");
  const lazy = new SkiaEditorParagraphs(),
    eager = new SkiaEditorParagraphs();
  const style = { family: "ui", size: 14, lineHeight: 1.4 } as const;
  let shapes = 0;
  const create = (value: string) => {
    shapes++;
    return text.editingLayout(value, style, 90, kit.BLACK);
  };
  try {
    eager.update(source, [], "wrapped", create);
    shapes = 0;
    lazy.update(source, [], "wrapped", create, true, "wrapped");
    expect(shapes).toBe(1);
    expect(lazy.heightEstimated).toBe(true);
    const start = lazy.prepare(0, 300);
    expect(start).toBe(0);
    expect(shapes).toBe(2);
    for (const line of [399, 256, 128]) {
      const offset = source.indexOf(`${String(line)}:`);
      const caret = lazy.caret(offset);
      expect(lazy.hit(caret.left, caret.top + caret.height / 2)).toBe(offset);
    }
    expect(lazy.heightEstimated).toBe(false);
    expect(lazy.height).toBe(eager.height);
    expect(lazy.width).toBe(eager.width);
    for (const line of [0, 127, 128, 255, 256, 383, 384, 399]) {
      const offset = source.indexOf(`${String(line)}:`);
      for (const at of [offset, offset + 12, offset + 24]) {
        const actual = lazy.caret(at),
          expected = eager.caret(at);
        expect(actual).toEqual(expected);
        expect(lazy.hit(actual.left, actual.top + actual.height / 2)).toBe(
          eager.hit(actual.left, actual.top + actual.height / 2),
        );
      }
      expect(lazy.ranges(offset, offset + 25)).toEqual(eager.ranges(offset, offset + 25));
    }
  } finally {
    lazy.dispose();
    eager.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("editing visual row metrics retain wrap boundaries without exposing the caret sentinel", () => {
  const { fonts, text } = makeText();
  const source = "alpha beta gamma delta\n\nlast\n";
  const layout = text.editingLayout(
    source,
    { family: "ui", size: 14, lineHeight: 1.4 },
    50,
    kit.BLACK,
  );
  try {
    const rows = layout.getLineMetrics();
    expect(rows.length).toBeGreaterThan(source.split("\n").length);
    expect(rows[0].startIndex).toBe(0);
    expect(
      requireFixture(rows.at(-1), "skia-paragraph.test.ts:1097: expected rows.at(-1)").startIndex,
    ).toBe(source.length);
    expect(
      requireFixture(rows.at(-1), "skia-paragraph.test.ts:1098: expected rows.at(-1)")
        .endIncludingNewline,
    ).toBe(source.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      expect(row.endIncludingNewline).toBeLessThanOrEqual(source.length);
      expect(row.lineNumber).toBe(i);
      expect(row.baseline).toBeGreaterThan(i ? rows[i - 1].baseline : 0);
      const caret = layout.caret(row.startIndex);
      expect(caret.top + caret.height / 2).toBeGreaterThan(row.baseline - row.ascent);
      expect(caret.top + caret.height / 2).toBeLessThan(row.baseline + row.descent);
    }
    expect(
      rows.some((row) => !row.isHardBreak && row.endIncludingNewline < source.indexOf("\n")),
    ).toBe(true);
  } finally {
    layout.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(() => layout.getLineMetrics()).toThrow("disposed");
  expect(text.resourceCount).toBe(0);
});

test("document visual rows preserve block separators and resolve unknown wrapped prefixes", () => {
  const { fonts, text } = makeText();
  const source =
    Array.from({ length: 270 }, (_, i) => `${String(i)}: alpha beta gamma`).join("\n") + "\n";
  const style = { family: "ui", size: 14, lineHeight: 1.4 } as const;
  const blocks = new SkiaEditorParagraphs();
  const whole = text.editingLayout(source, style, 60, kit.BLACK);
  let shapes = 0;
  try {
    blocks.update(
      source,
      [],
      "rows",
      (value) => {
        shapes++;
        return text.editingLayout(value, style, 60, kit.BLACK);
      },
      true,
      "wrapped",
    );
    const distant = source.indexOf("256:");
    const partial = blocks.visualRows(distant, source.length);
    expect(partial.length).toBeGreaterThan(14);
    expect(partial.every((row) => row.number === null)).toBe(true);
    expect(shapes).toBe(2); // one shared strut/final-empty owner and one nonempty block
    const rows = blocks.visualRows(0, source.length);
    const expected = whole.getLineMetrics();
    expect(rows).toHaveLength(expected.length);
    rows.forEach((row, index) => {
      expect(row.number).toBe(index);
      expect(row.from).toBe(expected[index].startIndex);
      expect(row.to).toBe(expected[index].endIncludingNewline);
      const caret = blocks.caret(row.from);
      expect(caret.top + caret.height / 2).toBeGreaterThan(row.top);
      expect(caret.top + caret.height / 2).toBeLessThan(row.top + row.height);
    });
    expect(
      requireFixture(rows.at(-1), "skia-paragraph.test.ts:1155: expected rows.at(-1)").from,
    ).toBe(source.length);
    expect(blocks.visualRows(source.length, source.length)).toEqual([
      requireFixture(rows.at(-1), "skia-paragraph.test.ts:1156: expected rows.at(-1)"),
    ]);
    const count = shapes;
    blocks.update(
      source,
      [],
      "rows",
      (value) => {
        shapes++;
        return text.editingLayout(value, style, 60, kit.BLACK);
      },
      true,
      "wrapped",
    );
    expect(blocks.visualRows(0, source.length)).toEqual(rows);
    expect(shapes).toBe(count);
  } finally {
    blocks.dispose();
    whole.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(() => blocks.visualRows(0, 0)).toThrow("disposed");
  expect(text.resourceCount).toBe(0);
});

test("measured visual rows survive native-owner eviction and invalidate with layout context", () => {
  const { fonts, text } = makeText();
  const source = Array.from({ length: 2560 }, (_, i) => `line ${String(i)}`).join("\n");
  const style = { family: "ui", size: 14, lineHeight: 1.4 } as const;
  const blocks = new SkiaEditorParagraphs();
  let shapes = 0;
  const create = (width: number) => (value: string) => {
    shapes++;
    return text.editingLayout(value, style, width, kit.BLACK);
  };
  try {
    blocks.update(source, [], "wide", create(90), true, "wrapped");
    const first = blocks.visualRows(0, 1);
    for (let i = 128; i < 2560; i += 128) {
      const at = source.indexOf(`line ${String(i)}\n`);
      blocks.visualRows(at, at + 1);
    }
    const count = shapes;
    expect(blocks.visualRows(0, 1)).toEqual(first);
    expect(shapes).toBe(count);
    const final = blocks.visualRows(source.length, source.length);
    expect(final).toHaveLength(1);
    expect(final[0].number).not.toBeNull();
    expect(final[0].to).toBe(source.length);
    blocks.update(source, [], "wide", create(90), true, "wrapped");
    // Update may restore an evicted empty strut, but querying retained metrics
    // must not recreate the first block's native paragraph.
    const afterUpdate = shapes;
    expect(blocks.visualRows(0, 1)).toEqual(first);
    expect(shapes).toBe(afterUpdate);
    blocks.update(source, [], "narrow", create(30), true, "wrapped");
    const at = source.indexOf("line 2432\n");
    expect(blocks.visualRows(at, at + 1)[0].number).toBeNull();
    expect(blocks.visualRows(0, 1)[0].to).toBeLessThan(first[0].to);
  } finally {
    blocks.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("incremental row measurement preserves a distant viewport and publishes only complete tables", () => {
  const { fonts, text } = makeText();
  const source =
    Array.from({ length: 270 }, (_, i) => `${String(i)}: alpha beta gamma`).join("\n") + "\n";
  const style = { family: "ui", size: 14, lineHeight: 1.4 } as const;
  const blocks = new SkiaEditorParagraphs();
  let shapes = 0;
  const create = (value: string) => {
    shapes++;
    return text.editingLayout(value, style, 60, kit.BLACK);
  };
  try {
    blocks.update(source, [], "incremental", create, true, "wrapped");
    const offset = source.indexOf("256:");
    let top = blocks.caret(offset).top + 3;
    const localY = blocks.caret(offset).top - top;
    expect(blocks.measuredRows).toBeNull();
    let complete = false;
    let steps = 0;
    while (!complete && steps < 4) {
      const count = shapes;
      const next = blocks.measureRows(top);
      top = next.top;
      complete = next.complete;
      steps++;
      expect(shapes - count).toBeLessThanOrEqual(1);
      expect(blocks.caret(offset).top - top).toBeCloseTo(localY, 8);
      if (!complete) expect(blocks.measuredRows).toBeNull();
    }
    expect(complete).toBe(true);
    expect(steps).toBe(4);
    const count = shapes;
    const rows = requireFixture(
      blocks.measuredRows,
      "skia-paragraph.test.ts:1254: expected blocks.measuredRows",
    );
    expect(rows).toEqual(blocks.visualRows(0, source.length));
    expect(rows.every((row, index) => row.number === index)).toBe(true);
    expect(blocks.measuredRows).toBe(rows);
    expect(blocks.measureRows(top)).toEqual({ top, complete: true });
    expect(shapes).toBe(count);
    blocks.update(source, [], "incremental", create, true, "wrapped");
    expect(blocks.measuredRows).toEqual(rows);
    blocks.update(source + "changed", [], "incremental", create, true, "wrapped");
    expect(blocks.measuredRows).toBeNull();
    expect(blocks.measureRows(top).complete).toBe(true);
    expect(
      requireFixture(
        requireFixture(
          blocks.measuredRows,
          "skia-paragraph.test.ts:1265: expected blocks.measuredRows",
        ).at(-1),
        "skia-paragraph.test.ts:1265: expected blocks.measuredRows!.at(-1)",
      ).to,
    ).toBe(source.length + 7);
    expect(() => blocks.measureRows(NaN)).toThrow("Invalid editor viewport top");
  } finally {
    blocks.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(() => blocks.measureRows(0)).toThrow("disposed");
  expect(() => blocks.measuredRows).toThrow("disposed");
  expect(text.resourceCount).toBe(0);
});

test("measured range frames match shaped geometry across evicted wrapped blocks", () => {
  const { fonts, text } = makeText();
  const source =
    Array.from({ length: 2304 }, (_, i) => `${String(i)}: alpha beta gamma delta`).join("\n") +
    "\n";
  const style = { family: "ui", size: 14, lineHeight: 1.4 } as const;
  const blocks = new SkiaEditorParagraphs();
  let shapes = 0;
  try {
    blocks.update(
      source,
      [],
      "frames",
      (value) => {
        shapes++;
        return text.editingLayout(value, style, 90, kit.BLACK);
      },
      true,
      "wrapped",
    );
    expect(blocks.rangeFrame(0, source.length)).toBeNull();
    while (!blocks.measureRows(0).complete) {}
    const count = shapes;
    const full = requireFixture(
      blocks.rangeFrame(0, source.length),
      "skia-paragraph.test.ts:1299: expected blocks.rangeFrame(0, source.length)",
    );
    expect(shapes).toBe(count);
    const firstEnd = source.indexOf("\n");
    const separator = requireFixture(
      blocks.rangeFrame(firstEnd, firstEnd + 1),
      "skia-paragraph.test.ts:1302: expected blocks.rangeFrame(firstEnd, firstEnd + 1)",
    );
    expect(separator.width).toBe(0);
    for (const [start, end] of [
      [0, source.length],
      [3, source.length - 4],
      [firstEnd, firstEnd + 1],
      [0, 0],
      [source.length, source.length],
    ]) {
      const before = shapes;
      const actual = requireFixture(
        blocks.rangeFrame(start, end),
        "skia-paragraph.test.ts:1312: expected blocks.rangeFrame(start, end)",
      );
      expect(shapes - before).toBeLessThanOrEqual(2);
      // Compare against the existing glyph rectangles used for painting selection.
      // A single giant SkParagraph has different floating-point accumulation
      // from the block layouts actually painted by this editor.
      const rects = start === end ? [blocks.caret(start)] : blocks.ranges(start, end);
      const left = Math.min(...rects.map((rect) => rect.left));
      const top = Math.min(...rects.map((rect) => rect.top));
      const right = Math.max(...rects.map((rect) => rect.left + rect.width));
      const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
      expect(actual).toEqual({ left, top, width: right - left, height: bottom - top });
    }
    expect(full.height).toBeGreaterThan(2304 * 19);
    expect(() => blocks.rangeFrame(-1, 0)).toThrow("Invalid editor geometry interval");
    blocks.update(
      source,
      [],
      "narrower",
      (value) => text.editingLayout(value, style, 60, kit.BLACK),
      true,
      "wrapped",
    );
    expect(blocks.rangeFrame(0, source.length)).toBeNull();
  } finally {
    blocks.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(() => blocks.rangeFrame(0, 0)).toThrow("disposed");
  expect(text.resourceCount).toBe(0);
});

test("glyph range hit testing identifies both halves of a painted glyph and excludes empty space", () => {
  const { fonts, text } = makeText();
  const source = "alpha beta\ngamma";
  const shape = text.editingLayout(
    source,
    { family: "ui", size: 14, lineHeight: 1.4 },
    45,
    kit.BLACK,
  );
  try {
    for (let index = 0; index < source.length; index++) {
      if (source[index] === "\n") continue;
      const rectangles = shape.ranges(index, index + 1);
      for (const rect of rectangles) {
        if (!rect.width) continue;
        for (const fraction of [0.2, 0.8]) {
          expect(
            shape.hitRange(rect.left + rect.width * fraction, rect.top + rect.height / 2),
          ).toEqual({ start: index, end: index + 1 });
        }
      }
    }
    expect(shape.hitRange(-20, 5)).toBeNull();
    expect(shape.hitRange(500, 5)).toBeNull();
    expect(shape.hitRange(0, -10)).toBeNull();
    expect(shape.hitRange(0, shape.height + 10)).toBeNull();
  } finally {
    shape.dispose();
    text.dispose();
    fonts.dispose();
  }
  expect(() => shape.hitRange(0, 0)).toThrow("disposed");
  expect(text.resourceCount).toBe(0);
});

test("styled ranges retain inherited numeric font weight and exact caret geometry", () => {
  const { fonts, text } = makeText();
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const make = kit.ParagraphBuilder.MakeFromFontCollection;
  const weights: number[] = [];
  kit.ParagraphBuilder.MakeFromFontCollection = (...args) => {
    const builder = make(...args);
    const push = builder.pushStyle.bind(builder);
    builder.pushStyle = (style) => {
      for (const variation of style.fontVariations ?? [])
        if (variation.axis === "wght") weights.push(variation.value);
      push(style);
    };
    return builder;
  };
  const source = "Hamburgefonts 0123456789";
  try {
    for (const weight of [600, 800, 950]) {
      const style = { family: "ui", size: 30, weight, nowrap: true } as const;
      const plain = text.editingLayout(source, style, 1000, kit.BLACK);
      weights.length = 0;
      const decorated = text.editingLayout(source, style, 1000, kit.BLACK, {
        state: {
          text: source,
          ranges: [{ start: 0, end: source.length, format: { underline: true } }],
          links: [],
        },
      });
      try {
        expect(weights).toContain(weight);
        expect(weights.every((value) => value === weight)).toBe(true);
        const explicit = text.editingLayout(
          source,
          { ...style, weight: "normal" },
          1000,
          kit.BLACK,
          {
            state: {
              text: source,
              ranges: [{ start: 0, end: source.length, format: { weight } }],
              links: [],
            },
          },
        );
        try {
          expect(explicit.width).toBeCloseTo(plain.width, 4);
          expect(weights.every((value) => value === weight)).toBe(true);
        } finally {
          explicit.dispose();
        }
        expect(decorated.width).toBeCloseTo(plain.width, 4);
        for (let at = 0; at <= source.length; at++)
          expect(decorated.caret(at)).toEqual(plain.caret(at));
      } finally {
        decorated.dispose();
        plain.dispose();
      }
    }
  } finally {
    kit.ParagraphBuilder.MakeFromFontCollection = make;
    text.dispose();
    fonts.dispose();
  }
});

test("Skia range slants distinguish oblique, italic and an explicit normal reset", () => {
  const { fonts, text } = makeText();
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const make = kit.ParagraphBuilder.MakeFromFontCollection;
  const slants: unknown[] = [];
  kit.ParagraphBuilder.MakeFromFontCollection = (...args) => {
    const builder = make(...args),
      push = builder.pushStyle.bind(builder);
    builder.pushStyle = (style) => {
      slants.push(style.fontStyle?.slant);
      push(style);
    };
    return builder;
  };
  try {
    for (const [fontStyle, expected] of [
      ["normal", kit.FontSlant.Upright],
      ["italic", kit.FontSlant.Italic],
      ["oblique", kit.FontSlant.Oblique],
    ] as const) {
      slants.length = 0;
      const layout = text.editingLayout(
        "abc",
        { family: "ui", size: 20, italic: true },
        300,
        kit.BLACK,
        {
          state: { text: "abc", ranges: [{ start: 0, end: 3, format: { fontStyle } }], links: [] },
        },
      );
      try {
        expect(slants).toEqual([expected]);
        expect(layout.width).toBeGreaterThan(0);
      } finally {
        layout.dispose();
      }
    }
  } finally {
    kit.ParagraphBuilder.MakeFromFontCollection = make;
    text.dispose();
    fonts.dispose();
  }
});

test("rich run line heights distinguish absolute inheritance from multipliers", () => {
  const { fonts, text } = makeText();
  const shape = (lineHeight: number | { unit: "px"; value: number } | "normal", scale = 1) =>
    text.editingLayout("word", { family: "ui", size: 20, lineHeight: 1.2 }, 500, kit.BLACK, {
      state: {
        text: "word\u200b",
        links: [],
        ranges: [{ start: 0, end: 4, format: { scale, lineHeight } }],
      },
    });
  try {
    const fixed = shape({ unit: "px", value: 80 }, 2),
      multiplied = shape(4, 2),
      ordinary = shape("normal", 2),
      base = shape(1.2);
    try {
      expect(fixed.height).toBeCloseTo(80, 4);
      expect(multiplied.height).toBeCloseTo(160, 4);
      expect(ordinary.height).toBeLessThan(fixed.height);
      expect(base.height).toBeCloseTo(24, 4);
      expect(fixed.width).toBe(multiplied.width);
    } finally {
      fixed.dispose();
      multiplied.dispose();
      ordinary.dispose();
      base.dispose();
    }
    expect(() => shape({ unit: "px", value: -1 })).toThrow("run line height");
    const zero = shape(0, 2);
    try {
      expect(zero.height).toBe(24);
    } finally {
      zero.dispose();
    }
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("shared rich shaping matches CSS mixed-run metrics under natural and explicit parents", () => {
  const physicalFace = new Uint8Array(
    readFileSync(new URL("../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: physicalFace }));
  const text = new SkiaParagraphText(kit, fonts);
  try {
    for (const parent of [1.2, "normal"] as const) {
      const cases: readonly [readonly (number | "normal")[], number][] = [
        [[0], parent === "normal" ? 25 : 24],
        [[2], 80],
        [[2.0125], 80.5],
        [[4], 160],
        [[1, "normal"], 50],
        [["normal", 1], 50],
        [[0, "normal"], 50],
        [["normal", 0], 50],
      ];
      for (const [heights, expected] of cases) {
        const value = "word".repeat(heights.length) + "\u200b";
        const shape = text.editingLayout(
          value,
          { family: "ui", size: 20, lineHeight: parent },
          500,
          kit.BLACK,
          {
            state: {
              text: value,
              links: [],
              ranges: heights.map((lineHeight, index) => ({
                start: index * 4,
                end: (index + 1) * 4,
                format: { scale: 2, lineHeight },
              })),
            },
          },
        );
        try {
          expect(shape.height).toBe(expected);
        } finally {
          shape.dispose();
        }
      }
    }
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("rich document tree geometry preserves empty blocks and selection direction", async () => {
  const { fonts, text } = makeText();
  const host = {
    editingLayoutAsync: (request: Parameters<typeof text.editingLayoutAsync>[0]) =>
      fixturePromise(() =>
        text.editingLayout(
          request.value,
          request.style,
          request.width,
          request.color,
          request.styled,
          request.paint,
        ),
      ),
  };
  const color = kit.BLACK;
  const root = parseRichHtml(
    "<p>alpha</p><blockquote><p></p><p>beta</p></blockquote>",
    wordProcessorPolicy(() => false),
  ).root;
  const source = new RichDocumentSource(
    richBlockFlow(root, () => false),
    () => false,
  );
  const plans = source.paragraphs.map(({ source }) => ({
    source: source.text,
    hardBreaks: source.hardBreaks,
    style: { family: "ui", size: 20 } as const,
    color,
    ranges: [],
    whitespace: "normal" as const,
    gapBefore: 8,
    insetLeft: 4,
    insetRight: 4,
  }));
  try {
    {
      expect(
        SkiaRichDocument.prepare(
          host,
          plans.slice(1),
          200,
          null,
          new AbortController().signal,
          source,
        ),
      ).rejects.toThrow("do not match");
      await Promise.resolve();
    }
    expect(text.resourceCount).toBe(0);
    const layout = await SkiaRichDocument.prepare(
      host,
      plans,
      200,
      null,
      new AbortController().signal,
      source,
    );
    try {
      const empty = { path: [1, 0], offset: 0 };
      const box = layout.treeCaret(empty);
      expect(layout.treeHit(box.left, box.top + box.height / 2)).toEqual(empty);
      const anchor = { path: [0, 0], offset: 2 },
        focus = { path: [1, 1, 0], offset: 2 };
      const rects = layout.treeRanges({ anchor, focus });
      expect(rects).toEqual(layout.treeRanges({ anchor: focus, focus: anchor }));
      expect(rects).toContainEqual(box);
      expect(rects).toEqual(layout.ranges({ block: 0, offset: 2 }, { block: 2, offset: 2 }));
      expect(layout.treeRanges({ anchor: empty, focus: empty })).toEqual([]);
      expect(layout.treeCaret({ path: [], offset: 1 }, 1)).toEqual(box);
      expect(layout.treeCaret({ path: [], offset: 1 }, -1)).toEqual(
        layout.caret({ block: 0, offset: 5 }),
      );
      expect(() => layout.treeCaret({ path: [99], offset: 0 })).toThrow();
      layout.dispose();
      const caught = (action: () => unknown) => {
        try {
          action();
        } catch (error) {
          return error;
        }
      };
      const retired = caught(() => layout.treeCaret(empty));
      expect(retired).toBeInstanceOf(Error);
      expect(caught(() => layout.treeHit(0, 0))).toBe(retired);
      expect(caught(() => layout.treeRanges({ anchor, focus }))).toBe(retired);
    } finally {
      layout.dispose();
    }
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("rich paragraph cache shares leases for equivalent shaping defaults", async () => {
  const { fonts, text } = makeText();
  const cache = new SkiaRichParagraphCache();
  const host = { editingLayoutAsync: text.editingLayoutAsync.bind(text) };
  const style = { family: "ui", size: 20 };
  const signal = new AbortController().signal;
  const resources: SkiaRichParagraph[] = [];
  try {
    const first = await cache.prepare(host, "  foo", style, 100, kit.BLACK, [], null, signal);
    resources.push(first);
    const same = await cache.prepare(
      host,
      "  foo",
      style,
      100,
      kit.BLACK,
      [],
      null,
      signal,
      "normal",
      [],
      [],
      [],
      [],
    );
    resources.push(same);
    const preserved = await cache.prepare(
      host,
      "  foo",
      style,
      100,
      kit.BLACK,
      [],
      null,
      signal,
      "pre-wrap",
    );
    resources.push(preserved);
    expect(same).toBe(first);
    expect(preserved).not.toBe(first);
    expect(preserved.offsets.text).not.toBe(first.offsets.text);
    cache.dispose();
    expect(same.caret(2).height).toBeGreaterThan(0);
  } finally {
    for (const paragraph of resources) paragraph.dispose();
    cache.dispose();
    fonts.dispose();
  }
});
