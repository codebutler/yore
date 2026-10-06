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
import { SkiaParagraphText } from "./skia-paragraph.ts";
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

test("break-word wraps long labels while retaining ordinary word and nowrap behavior", () => {
  const { fonts, text } = makeText();
  const surface = kit.MakeSurface(120, 160)!;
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

test("native paragraph measures distinct intrinsic widths and width-dependent lines", () => {
  const { fonts, text } = makeText();
  const surface = kit.MakeSurface(120, 100)!;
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
      const pixels = image.readPixels(0, 0, {
        width: 120,
        height: 100,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })!;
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

test("paragraph failures release transient native handles", () => {
  const { fonts, text } = makeText();
  try {
    expect(() => text.measure("🙂", { family: "ui", size: 20 })).toThrow("Missing glyph");
    const typography = { size: 20 };
    let failure: unknown;
    try {
      text.measure("alpha beta", typography, 10);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("min-content");
    expect((failure as Error).message).toContain('"text":"alpha beta"');
    expect((failure as Error).message).toContain('"width":10');
    expect((failure as Error).cause).toEqual({
      text: "alpha beta",
      content: "alpha beta",
      style: typography,
      width: 10,
      inlineWidth: 10,
      minContentWidth: 40,
      maxContentWidth: 80,
      styled: null,
      canvasText: false,
    });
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
  const surface = kit.MakeSurface(100, 40)!;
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
    const surface = kit.MakeSurface(120, 40)!;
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
  const surface = kit.MakeSurface(200, 200)!;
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
      const pixels = image.readPixels(0, 0, {
        width: 200,
        height: 200,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })!;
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
  const surface = kit.MakeSurface(300, 100)!;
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
    expect(() => text.measure("alpha\tbeta", style)).toThrow("tab-stop");
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});
