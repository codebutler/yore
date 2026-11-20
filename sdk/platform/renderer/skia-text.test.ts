import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
test("wrapped anonymous flex text retains its allocated width after paragraph measurement", () => {
  const text = new SkiaText(kit, { ui: face });
  const root = new Box().flexRow().items("center").w(70).h(60).text("one two three");
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const typography = {
    family: "ui" as const,
    size: 20,
    lineHeight: { unit: "px" as const, value: 20 },
  };
  try {
    expect(text.measure("one two three", typography)).toMatchObject({ width: 104, height: 20 });
    expect(text.measure("one two three", typography, 70)).toMatchObject({
      width: 56,
      height: 40,
    });
    layout.flush(scene, {
      typography,
      measureText: (value, style, width) => text.measure(value, style, width),
      metrics: {
        viewportWidth: 70,
        viewportHeight: 60,
        containingWidth: 70,
        containingHeight: 60,
        fontSize: 20,
        characterWidth: 10,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
    });
    expect(layout.get(root.id).textRect).toMatchObject({
      left: 0,
      top: 10,
      width: 70,
      height: 40,
    });
  } finally {
    layout.dispose();
    scene.dispose();
    text.dispose();
  }
});

test("text measurement and painting share glyph positions, spacing and baseline", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(240, 80),
    "skia-text.test.ts:61: expected kit.MakeSurface(240, 80)",
  );
  const paint = new kit.Paint();
  let image;
  try {
    const style = {
      size: 20,
      letterSpacing: 0.05,
      lineHeight: { unit: "px", value: 30 },
      align: "right",
    } as const;
    const value = "12 ±÷×−";
    const measured = text.measure(value, style);
    expect(measured.height).toBe(30);
    expect(measured.width).toBeGreaterThan(30);
    expect(measured.baseline).toBeGreaterThan(0);
    expect(measured.baseline).toBeLessThan(30);
    expect(text.measure(value, { ...style, letterSpacing: 0 }).width).toBe(
      measured.width - Array.from(value).length,
    );
    surface.getCanvas().clear(kit.BLACK);
    paint.setColor(kit.WHITE);
    expect(text.draw(surface.getCanvas(), value, style, 10, 10, 200, paint)).toEqual(measured);
    surface.flush();
    image = surface.makeImageSnapshot();
    const pixels = requireFixture(
      image.readPixels(0, 0, {
        width: 240,
        height: 80,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-text.test.ts:85: expected image.readPixels(0, 0, { width: 240, height: 80, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
    );
    let lit = 0;
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 240; x++) {
        if (pixels[(y * 240 + x) * 4] === 0) continue;
        lit++;
        expect(x).toBeGreaterThanOrEqual(Math.floor(210 - measured.width));
        expect(x).toBeLessThanOrEqual(210);
        expect(y).toBeGreaterThanOrEqual(10);
        expect(y).toBeLessThan(40);
      }
    expect(lit).toBeGreaterThan(50);
    expect(text.resourceCount).toBe(2); // Font provider plus the retained paint paragraph.
    text.measure("99", style);
    expect(text.resourceCount).toBe(2);
  } finally {
    image?.delete();
    paint.delete();
    surface.dispose();
    text.dispose();
  }
  expect(text.resourceCount).toBe(0);
  expect(() => text.measure("1", { size: 20 })).toThrow("disposed");
  text.dispose();
});

test("unresolved fonts fail explicitly; a missing glyph is reported, not thrown", () => {
  const missing: number[] = [];
  const text = new SkiaText(
    kit,
    { ui: face },
    { missingGlyphs: ({ codePoint }) => missing.push(codePoint) },
  );
  try {
    expect(() => text.measure("1", { size: "inherit" })).toThrow("resolved");
    expect(() => text.measure("1", { family: "display", size: 20 })).toThrow("not registered");
    expect(text.measure("🙂", { size: 20 }).width).toBeGreaterThanOrEqual(0);
    text.measure("🙂🙂", { size: 20 });
    expect(missing).toEqual([0x1f642]);
  } finally {
    text.dispose();
  }
});

test("plain preformatted text preserves spaces and hard lines without soft wrapping", () => {
  const text = new SkiaText(kit, { ui: face });
  const style = { size: 20, lineHeight: 1, pre: true } as const;
  try {
    // A three-character line stays three characters wide even in a one-pixel
    // column. The explicit newline, rather than the width, makes line two.
    expect(text.measure(" 12\n3 ", style, 1)).toMatchObject({ width: 24, height: 40 });
    expect(text.intrinsic(" 12\n3 ", style)).toEqual({ minWidth: 24, maxWidth: 24 });
    expect(text.measure(" 12\r\n3 ", style, 1)).toEqual(text.measure(" 12\n3 ", style, 1));
    // "1", then a tab to the 64px stop, then "2".
    expect(text.measure("1\t2", style).width).toBe(72);
    // Carets at spaces, tabs and EOL paint a blank cell. Normal paragraph
    // measurement collapses that cell; preformatted measurement retains it.
    expect(text.measure(" ", { ...style, pre: false }).width).toBe(0);
    expect(text.measure(" ", style).width).toBe(8);
  } finally {
    text.dispose();
  }
});

test("display role inks Bitcount in the text colour and keeps fractional browser advances", () => {
  const bytes = new Uint8Array(readFileSync(new URL("../../../fonts/gf-02.woff2", import.meta.url)))
    .buffer;
  const text = new SkiaText(kit, { display: bytes });
  const surface = requireFixture(
    kit.MakeSurface(320, 60),
    "skia-text.test.ts:155: expected kit.MakeSurface(320, 60)",
  );
  const paint = new kit.Paint();
  try {
    const style = { family: "display", size: 26, lineHeight: 1.05 } as const;
    // Actual Chromium Canvas measureText with the same file: 78.00010681152344.
    expect(text.measure("Error", style).width).toBeCloseTo(78.00010681152344, 3);
    for (const value of ["0123456789", ".-", "Error"])
      expect(text.measure(value, style).width).toBeGreaterThan(0);
    surface.getCanvas().clear(kit.WHITE);
    // The display face has no colour tables (fonts/CORE-RENDERER-SOURCE.md): it
    // inks in the paint, so the theme accent reaches it.
    paint.setColor(kit.Color(0, 160, 0, 1));
    text.draw(surface.getCanvas(), "Error", style, 10, 10, 280, paint);
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 320,
          height: 60,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:170: expected image.readPixels(0, 0, { width: 320, height: 60, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
      let inked = 0,
        palette = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixelAt(pixels, i + 1) > pixelAt(pixels, i) + 60 &&
          pixelAt(pixels, i + 1) > pixelAt(pixels, i + 2) + 60
        )
          inked++;
        if (
          pixelAt(pixels, i) > pixelAt(pixels, i + 1) + 10 &&
          pixelAt(pixels, i + 2) > pixelAt(pixels, i + 1) + 10
        )
          palette++;
      }
      expect(inked).toBeGreaterThan(20);
      expect(palette).toBe(0);
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("normal text collapses ASCII whitespace but preserves non-breaking spaces", () => {
  const text = new SkiaText(kit, { ui: face });
  try {
    const style = { size: 20, lineHeight: 1 } as const;
    expect(text.measure(" \talpha\n beta ", style)).toEqual(text.measure("alpha beta", style));
    expect(text.measure("", style).width).toBe(0);
    expect(text.measure(" \t\n\r\f ", style).width).toBe(0);
    expect(text.measure("\u00a0", style).width).toBeGreaterThan(0);
    expect(text.measure("\u00a0alpha\u00a0", style).width).toBe(56);
    expect(text.measure("alpha beta", style, 48).height).toBe(40);
    expect(text.measure("alpha beta", { ...style, nowrap: true }, 48).height).toBe(20);
    const ellipsis = { ...style, ellipsis: true } as const;
    expect(text.intrinsic("alpha beta", ellipsis)).toEqual({ minWidth: 80, maxWidth: 80 });
    expect(text.measure("alpha beta", ellipsis, 48)).toMatchObject({
      width: 80,
      height: 20,
    });
    expect(text.measure("alpha beta", ellipsis, 10).height).toBe(20);
  } finally {
    text.dispose();
  }
});

test("unbreakable text preserves single-line overflow and alignment", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(120, 50),
    "skia-text.test.ts:220: expected kit.MakeSurface(120, 50)",
  );
  const paint = new kit.Paint();
  try {
    const style = { size: 20, lineHeight: 1 } as const;
    const natural = text.measure("Button", style);
    const constrained = text.measure("Button", style, 20);
    expect(constrained).toEqual(natural);
    expect(constrained.width).toBeGreaterThan(20);
    const bounds: number[] = [];
    for (const align of ["left", "center", "right"] as const) {
      surface.getCanvas().clear(kit.BLACK);
      paint.setColor(kit.WHITE);
      expect(
        text.draw(surface.getCanvas(), "Button", { ...style, align }, 50, 0, 20, paint),
      ).toEqual(natural);
      surface.flush();
      const image = surface.makeImageSnapshot();
      try {
        const pixels = requireFixture(
          image.readPixels(0, 0, {
            width: 120,
            height: 50,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-text.test.ts:238: expected image.readPixels(0, 0, { width: 120, height: 50, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
        );
        let minX = 120;
        for (let y = 0; y < 50; y++)
          for (let x = 0; x < 120; x++) if (pixels[(y * 120 + x) * 4] > 0) minX = Math.min(minX, x);
        bounds.push(minX);
      } finally {
        image.delete();
      }
    }
    expect(bounds[0] - bounds[1]).toBeCloseTo((natural.width - 20) / 2, 0);
    expect(bounds[1] - bounds[2]).toBeCloseTo((natural.width - 20) / 2, 0);

    surface.getCanvas().clear(kit.BLACK);
    surface.getCanvas().save();
    surface.getCanvas().clipRect(kit.XYWHRect(50, 0, 20, 50), kit.ClipOp.Intersect, false);
    text.draw(surface.getCanvas(), "Button", { ...style, align: "center" }, 50, 0, 20, paint);
    surface.getCanvas().restore();
    const clipped = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        clipped.readPixels(0, 0, {
          width: 120,
          height: 50,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:263: expected clipped.readPixels(0, 0, { width: 120, height: 50, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.S",
      );
      let clippedInk = 0;
      for (let y = 0; y < 50; y++)
        for (let x = 0; x < 120; x++)
          if (pixels[(y * 120 + x) * 4] > 0) {
            clippedInk++;
            expect(x).toBeGreaterThanOrEqual(50);
            expect(x).toBeLessThan(70);
          }
      expect(clippedInk).toBeGreaterThan(0);
    } finally {
      clipped.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("italic synthesis changes pixels while preserving Paragraph geometry and resets", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(180, 60),
    "skia-text.test.ts:291: expected kit.MakeSurface(180, 60)",
  );
  const paint = new kit.Paint();
  const style = { size: 24, lineHeight: 1 } as const;
  const pixels = (italic: boolean) => {
    surface.getCanvas().clear(kit.BLACK);
    paint.setColor(kit.WHITE);
    text.draw(surface.getCanvas(), "Italic", { ...style, italic }, 10, 5, 160, paint);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      return requireFixture(
        image.readPixels(0, 0, {
          width: 180,
          height: 60,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:301: expected image.readPixels(0, 0, { width: 180, height: 60, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
    } finally {
      image.delete();
    }
  };
  try {
    const regularMetrics = text.measure("Italic", style);
    expect(text.measure("Italic", { ...style, italic: true })).toEqual(regularMetrics);
    const regular = pixels(false);
    const italic = pixels(true);
    const reset = pixels(false);
    expect(italic).not.toEqual(regular);
    expect(reset).toEqual(regular);
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("ellipsis preserves natural metrics and uses native aligned truncation", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(260, 50),
    "skia-text.test.ts:329: expected kit.MakeSurface(260, 50)",
  );
  const paint = new kit.Paint();
  const value = "LEFTmiddlemiddleRIGHT";
  const base = { family: "ui", size: 20, lineHeight: 1, ellipsis: true } as const;
  const styled = {
    ...base,
    lineHeight: { unit: "px", value: 24 },
    letterSpacing: 0.02,
    italic: true,
  } as const;
  const raster = (width: number, align: "left" | "center" | "right", italic = false) => {
    surface.getCanvas().clear(kit.BLACK);
    paint.setColor(kit.WHITE);
    const metrics = text.draw(
      surface.getCanvas(),
      value,
      { ...base, align, italic },
      10,
      10,
      width,
      paint,
    );
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      return {
        metrics,
        pixels: Uint8Array.from(
          requireFixture(
            image.readPixels(0, 0, {
              width: 260,
              height: 50,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-text.test.ts:357: expected image.readPixels(0, 0, { width: 260, height: 50, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
          ),
        ),
      };
    } finally {
      image.delete();
    }
  };
  const inkBounds = (pixels: Uint8Array) => {
    let minX = 260,
      maxX = -1,
      count = 0;
    for (let y = 0; y < 50; y++)
      for (let x = 0; x < 260; x++)
        if (pixels[(y * 260 + x) * 4] > 0) {
          count++;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
        }
    return { minX, maxX, count };
  };
  try {
    const natural = text.measure(value, base);
    expect(text.intrinsic(value, base)).toEqual({
      minWidth: natural.width,
      maxWidth: natural.width,
    });

    const fitting = (["left", "center", "right"] as const).map((align) => raster(220, align));
    expect(fitting.map(({ metrics }) => metrics)).toEqual([natural, natural, natural]);
    const fittingBounds = fitting.map(({ pixels }) => inkBounds(pixels));
    expect(fittingBounds[0].minX).toBeLessThan(fittingBounds[1].minX);
    expect(fittingBounds[1].minX).toBeLessThan(fittingBounds[2].minX);

    const truncated = (["left", "center", "right"] as const).map((align) => raster(40, align));
    expect(truncated.map(({ metrics }) => metrics)).toEqual([natural, natural, natural]);
    expect(truncated[1].pixels).toEqual(truncated[0].pixels);
    expect(truncated[2].pixels).toEqual(truncated[0].pixels);
    expect(inkBounds(truncated[0].pixels)).toMatchObject({ minX: 11, maxX: 49 });

    for (const width of [1, 0])
      for (const align of ["left", "center", "right"] as const)
        expect(inkBounds(raster(width, align).pixels).count).toBe(0);

    const regular = raster(40, "left");
    const italic = raster(40, "left", true);
    expect(italic.metrics).toEqual(regular.metrics);
    expect(italic.pixels).not.toEqual(regular.pixels);
    expect(text.draw(surface.getCanvas(), value, styled, 10, 10, 40, paint)).toEqual(
      text.measure(value, styled),
    );
    expect(text.resourceCount).toBe(15);
    expect(text.draw(surface.getCanvas(), "", base, 0, 0, 40, paint)).toEqual(
      text.measure("", base),
    );
    expect(text.draw(surface.getCanvas(), "\u00a0", base, 0, 0, 40, paint)).toEqual(
      text.measure("\u00a0", base),
    );
    expect(text.resourceCount).toBe(17);
    // A missing glyph draws (as a box when the collection has the face for
    // it) instead of failing the frame.
    expect(text.draw(surface.getCanvas(), "alpha beta 🙂", base, 0, 0, 40, paint)).toEqual(
      text.measure("alpha beta 🙂", base),
    );
    expect(text.resourceCount).toBe(18);

    surface.getCanvas().clear(kit.BLACK);
    surface.getCanvas().save();
    surface.getCanvas().clipRect(kit.XYWHRect(10, 10, 10, 24), kit.ClipOp.Intersect, false);
    text.draw(surface.getCanvas(), value, styled, 10, 10, 40, paint);
    surface.getCanvas().restore();
    surface.flush();
    const clipped = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        clipped.readPixels(0, 0, {
          width: 260,
          height: 50,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:436: expected clipped.readPixels(0, 0, { width: 260, height: 50, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.S",
      );
      let ink = 0;
      for (let y = 0; y < 50; y++)
        for (let x = 0; x < 260; x++)
          if (pixels[(y * 260 + x) * 4] > 0) {
            ink++;
            expect(x).toBeGreaterThanOrEqual(10);
            expect(x).toBeLessThan(20);
          }
      expect(ink).toBeGreaterThan(0);
    } finally {
      clipped.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("ellipsis keeps display glyphs inked in the text colour when truncated", () => {
  const display = new Uint8Array(
    readFileSync(new URL("../../../fonts/gf-02.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(kit, { display });
  const surface = requireFixture(
    kit.MakeSurface(100, 50),
    "skia-text.test.ts:467: expected kit.MakeSurface(100, 50)",
  );
  const paint = new kit.Paint();
  try {
    surface.getCanvas().clear(kit.WHITE);
    paint.setColor(kit.Color(0, 160, 0, 1));
    const style = {
      family: "display",
      size: 20,
      lineHeight: { unit: "px", value: 24 },
      letterSpacing: 0.02,
      italic: true,
      ellipsis: true,
    } as const;
    const natural = text.measure("Error 123456789", style);
    expect(text.draw(surface.getCanvas(), "Error 123456789", style, 10, 10, 60, paint)).toEqual(
      natural,
    );
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 100,
          height: 50,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:487: expected image.readPixels(0, 0, { width: 100, height: 50, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
      let inked = 0,
        palette = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixelAt(pixels, i + 1) > pixelAt(pixels, i) + 60 &&
          pixelAt(pixels, i + 1) > pixelAt(pixels, i + 2) + 60
        )
          inked++;
        if (
          pixelAt(pixels, i) > pixelAt(pixels, i + 1) + 10 &&
          pixelAt(pixels, i + 2) > pixelAt(pixels, i + 1) + 10
        )
          palette++;
      }
      expect(inked).toBeGreaterThan(10);
      expect(palette).toBe(0);
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("vertical text measures and draws as a top-to-bottom line", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(80, 120),
    "skia-text.test.ts:514: expected kit.MakeSurface(80, 120)",
  );
  const paint = new kit.Paint();
  paint.setColor(kit.WHITE);
  const horizontal = { family: "ui", size: 20, lineHeight: 1 } as const;
  const vertical = { ...horizontal, vertical: true };
  try {
    const flat = text.measure("alpha", horizontal);
    const turned = text.measure("alpha", vertical);
    expect(turned.width).toBeCloseTo(flat.height, 3);
    expect(turned.height).toBeCloseTo(flat.width, 3);
    expect(text.intrinsic("alpha", vertical)).toEqual({
      minWidth: turned.width,
      maxWidth: turned.width,
    });
    expect(text.draw(surface.getCanvas(), "alpha", vertical, 0, 0, turned.width, paint)).toEqual(
      turned,
    );
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 80,
          height: 120,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-text.test.ts:533: expected image.readPixels(0, 0, { width: 80, height: 120, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
      );
      const ink = (x0: number, y0: number, x1: number, y1: number) => {
        let count = 0;
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) if (pixels[(y * 80 + x) * 4] > 0) count++;
        return count;
      };
      const col = Math.ceil(turned.width) + 1;
      expect(ink(0, 0, col, 20)).toBeGreaterThan(0);
      expect(ink(0, 20, col, Math.floor(turned.height))).toBeGreaterThan(0);
      expect(ink(col + 8, 0, 80, 40)).toBe(0);
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("ellipsis draw preserves intrinsic width and whole-input admission beyond discovery width", () => {
  const text = new SkiaText(kit, { ui: face });
  const surface = requireFixture(
    kit.MakeSurface(40, 30),
    "skia-text.test.ts:562: expected kit.MakeSurface(40, 30)",
  );
  const paint = new kit.Paint();
  const style = { family: "ui", size: 20, lineHeight: 1, ellipsis: true } as const;
  const content = "x".repeat(130_000);
  try {
    const natural = text.measure(content, style);
    expect(natural.width).toBe(1_040_000);
    expect(text.draw(surface.getCanvas(), content, style, 0, 0, 40, paint)).toEqual(natural);
    expect(text.draw(surface.getCanvas(), `${content}🙂`, style, 0, 0, 40, paint)).toEqual(
      text.measure(`${content}🙂`, style),
    );
  } finally {
    paint.delete();
    surface.dispose();
    text.dispose();
  }
});

test("zero-basis menu text keeps its automatic minimum and matches the browser's final box", () => {
  const text = new SkiaText(kit, { ui: face });
  const label = new Text("Pin to Taskbar").style("inline").grow();
  const row = new Box().flexRow().gap(8).padX(10).padY(6).child(label);
  const root = new Box()
    .flexCol()
    .minW(120)
    .boxBorder()
    .border({ token: "foreground" }, 1)
    .padY(2)
    .child(row);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const typography = { family: "ui" as const, size: 14, letterSpacing: 0.03 };
  const widths: (number | undefined)[] = [];
  try {
    expect(text.intrinsic("Pin to Taskbar", typography)).toEqual({
      minWidth: 42.139827728271484,
      maxWidth: 84.27965545654297,
    });
    layout.flush(scene, {
      typography,
      intrinsicText: (value, style, styled) =>
        text.intrinsic(value, style, styled ? { state: styled } : null),
      measureText: (value, style, width, styled) => {
        widths.push(width);
        return text.measure(value, style, width, styled ? { state: styled } : null);
      },
      metrics: {
        viewportWidth: 320,
        viewportHeight: 480,
        containingWidth: 320,
        containingHeight: 480,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
    });
    expect(widths).not.toContain(0);
    // Real browser task-menu measurement: row 118x26, text box 98x14,
    // with 10px/6px row padding. Absolute placement belongs to its Surface.
    expect(layout.get(root.id).rect.width).toBe(120);
    expect(layout.get(row.id).rect).toMatchObject({ width: 118, height: 26 });
    expect(layout.get(label.id).rect).toMatchObject({ width: 98, height: 14 });
    expect(layout.get(label.id).rect.left - layout.get(row.id).rect.left).toBe(10);
    expect(layout.get(label.id).rect.top - layout.get(row.id).rect.top).toBe(6);
  } finally {
    layout.dispose();
    scene.dispose();
    text.dispose();
  }
});

test("zero-basis row text wraps at available width without shrinking below its word minimum", () => {
  const text = new SkiaText(kit, { ui: face });
  const label = new Text("one two three").style("inline").grow();
  const root = new Box().flexRow().w(70).child(label);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const typography = {
    family: "ui" as const,
    size: 20,
    lineHeight: { unit: "px" as const, value: 20 },
  };
  const environment: SceneLayoutEnvironment = {
    typography,
    measureText: (value, style, width) => text.measure(value, style, width),
    intrinsicText: (value, style) => text.intrinsic(value, style),
    metrics: {
      viewportWidth: 100,
      viewportHeight: 100,
      containingWidth: 100,
      containingHeight: 100,
      fontSize: 20,
      characterWidth: 10,
      safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
    },
  };
  try {
    layout.flush(scene, environment);
    expect(layout.get(label.id).rect).toMatchObject({ width: 70, height: 40 });
    scene.apply([{ type: "layout", id: root.id, changes: { width: { unit: "px", value: 20 } } }]);
    layout.flush(scene, environment);
    const minimum = text.intrinsic("one two three", typography).minWidth;
    expect(layout.get(label.id).rect.width).toBe(minimum);
    expect(layout.get(label.id).rect.height).toBe(60);
    expect(layout.get(root.id).rect.width).toBe(20);
    const styled = {
      state: {
        text: "one two three",
        ranges: [{ start: 8, end: 13, format: { scale: 2 } }],
        links: [],
      },
    };
    expect(text.intrinsic("one two three", typography, styled).minWidth).toBeGreaterThan(minimum);
  } finally {
    layout.dispose();
    scene.dispose();
    text.dispose();
  }
});

test("worker measurements publish a layout revision and retire with their font generation", async () => {
  const { bindModuleWorkerFactory } = await import("../make-worker.ts");
  const workers: {
    messages: Record<string, unknown>[];
    onmessage?: (event: unknown) => void;
    terminated: boolean;
    postMessage(message: Record<string, unknown>): void;
    terminate(): void;
  }[] = [];
  const unbind = bindModuleWorkerFactory(() => {
    const worker = {
      messages: [] as Record<string, unknown>[],
      terminated: false,
      postMessage(message: Record<string, unknown>) {
        this.messages.push(message);
      },
      terminate() {
        this.terminated = true;
      },
    };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const text = new SkiaText(kit, { ui: face });
  const value = "alpha beta ".repeat(500);
  const style = { family: "ui", size: 14 } as const;
  let changed = 0;
  const stop = text.onMeasurementsChanged(() => changed++);
  try {
    const estimate = text.measure(value, style, 100);
    await Bun.sleep(0);
    expect(workers).toHaveLength(1);
    const staleMessage = requiredFixtureProperty(
      requireFixture(workers[0], "Expected active worker"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage;
    await text.registerFallbackFont("late", face.slice(0));
    expect(workers[0].terminated).toBe(true);
    text.measure(value, style, 100);
    await Bun.sleep(0);
    expect(workers).toHaveLength(2);
    expect(workers[1].messages[0]).toMatchObject({
      fonts: { stacks: { ui: ["single-ui", "late"] } },
    });
    const metrics = {
      width: 100,
      height: 999,
      baseline: 12,
      minContentWidth: 8,
      maxContentWidth: 5000,
      lines: 50,
    };
    staleMessage({ data: { id: 1, result: metrics } });
    await Bun.sleep(0);
    expect(changed).toBe(0);
    expect(text.measurementRevision).toBe(0);
    requiredFixtureProperty(
      requireFixture(workers[1], "Expected replacement worker"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: metrics } });
    await Bun.sleep(0);
    expect(changed).toBe(1);
    expect(text.measurementRevision).toBe(1);
    expect(text.fontRevision).toBe(1);
    expect(text.measure(value, style, 100)).toEqual({ width: 100, height: 999, baseline: 12 });
    expect(estimate.height).not.toBe(999);
    expect(workers[1].messages).toHaveLength(2);
  } finally {
    stop();
    text.dispose();
    await unbind();
  }
  expect(workers.every((worker) => worker.terminated)).toBe(true);
});

function pixelAt(pixels: Uint8Array, index: number): number {
  return requireFixture(pixels[index], `Missing pixel at index ${String(index)}`);
}

test("editing requests preserve defaults and caller-owned cancellation", async () => {
  const text = new SkiaText(kit, { ui: face });
  const style = { family: "ui", size: 20 } as const;
  const controller = new AbortController();
  const request = Object.freeze({
    value: "one two three",
    style,
    width: 70,
    signal: controller.signal,
  });
  const baseline = text.editingLayout(request.value, style, request.width);
  try {
    const omitted = await text.editingLayoutAsync(request);
    const explicit = await text.deferredEditingLayout(() => {}, {
      ...request,
      color: undefined,
      styled: undefined,
      paint: undefined,
    });
    try {
      expect(omitted.getLineMetrics()).toEqual(baseline.getLineMetrics());
      expect(explicit.getLineMetrics()).toEqual(baseline.getLineMetrics());
      expect(request.signal).toBe(controller.signal);
      expect(controller.signal.aborted).toBe(false);
    } finally {
      omitted.dispose();
      explicit.dispose();
    }
    const reason = new Error("request retired");
    controller.abort(reason);
    expect(await text.editingLayoutAsync(request).catch((error: unknown) => error)).toBe(reason);
    expect(
      await text.deferredEditingLayout(() => {}, request).catch((error: unknown) => error),
    ).toBe(reason);
    expect(await text.richEditingLayout(() => {}, request).catch((error: unknown) => error)).toBe(
      reason,
    );
    await text.layoutsSettled();
  } finally {
    baseline.dispose();
    text.dispose();
  }
  expect(text.editingLayoutAsync(request)).rejects.toThrow("disposed");
  await Promise.resolve();
});

test("rich editing snapshots request fields before yielding", async () => {
  const text = new SkiaText(kit, { ui: face });
  const style = { family: "ui", size: 20 } as const;
  const controller = new AbortController();
  const replacement = new AbortController();
  const request = { value: "one two three", style, width: 70, signal: controller.signal };
  const baseline = text.editingLayout(request.value, request.style, request.width);
  try {
    await Bun.sleep(12);
    const pending = text.richEditingLayout(() => {}, request);
    request.value = "different";
    request.width = 400;
    request.signal = replacement.signal;
    replacement.abort(new Error("later request"));
    const shape = await pending;
    try {
      expect(shape.getLineMetrics()).toEqual(baseline.getLineMetrics());
    } finally {
      shape.dispose();
    }
    await text.layoutsSettled();
  } finally {
    baseline.dispose();
    text.dispose();
  }
});
