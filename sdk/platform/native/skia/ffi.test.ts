import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createNativeSkia } from "./ffi.ts";
import type { SkiaApi } from "../../renderer/skia-api.ts";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { NativeFontCollection } from "../../renderer/native-font-collection.ts";
import { SkiaParagraphText } from "../../renderer/skia-paragraph.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

nativeTest(
  "native normal wrapping matches CanvasKit and browser-measured Unicode word breaks",
  async () => {
    const owner = createNativeSkia(library!);
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    // Chromium, loaded Monaspace Krypton at 20px, normal white-space/word-break,
    // 100px content width. NBSP stays inside a word; a hyphen permits a break.
    const cases = [
      ["a supercalifragilistic b c", ["a", "supercalifragilistic", "b c"]],
      ["one two three four", ["one two", "three", "four"]],
      ["alpha\u00a0beta gamma", ["alpha\u00a0beta", "gamma"]],
      ["ab-cdefghijkl mn", ["ab-", "cdefghijkl", "mn"]],
      ["abcdefghijk", ["abcdefghijk"]],
    ] as const;
    const inspect = (kit: SkiaApi, source: string) => {
      const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }));
      const text = new SkiaParagraphText(kit, fonts);
      const shape = text.editingLayout(
        source,
        { family: "ui", size: 20, lineHeight: 1.4, wordBreak: "normal" },
        100,
      );
      try {
        return {
          // Ordinary (non-editing) text wraps the same way: CSS normal.
          measured: text.measure(source, { family: "ui", size: 20, lineHeight: 1.4 }, 100),
          rows: shape
            .getLineMetrics()
            .map((line) => source.slice(line.startIndex, line.endExcludingWhitespaces)),
          carets: Array.from({ length: source.length + 1 }, (_, offset) => shape.caret(offset, 1)),
          height: shape.height,
          width: shape.width,
        };
      } finally {
        shape.dispose();
        text.dispose();
        fonts.dispose();
      }
    };
    try {
      for (const [source, rows] of cases) {
        const reference = inspect(web, source);
        expect(reference.rows).toEqual([...rows]);
        expect(reference.measured.lines).toBe(rows.length);
        expect(reference.height).toBeCloseTo(rows.length * 28, 4);
        expect(inspect(owner.kit, source)).toEqual(reference);
      }
    } finally {
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);
const info = (kit: SkiaApi, width: number, height: number) => ({
  width,
  height,
  alphaType: kit.AlphaType.Unpremul,
  colorType: kit.ColorType.RGBA_8888,
  colorSpace: kit.ColorSpace.SRGB,
});

nativeTest(
  "native text executes shared paragraph caller with existing CSS, variation and supplied-font policy",
  async () => {
    const owner = createNativeSkia(library!);
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const faces = {
      ui: new Uint8Array(
        readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
      ).buffer,
    };
    const render = (kit: SkiaApi, weight: number) => {
      const fonts = new NativeFontCollection(kit, singleFaceFontAssets(faces));
      const text = new SkiaParagraphText(kit, fonts);
      const surface = kit.MakeSurface(360, 100)!;
      try {
        surface.getCanvas().clear(kit.TRANSPARENT);
        const style = { family: "ui" as const, size: 20, lineHeight: 1.4, weight };
        const metrics = text.draw(
          surface.getCanvas(),
          "Bun FFI native Skia",
          style,
          0,
          0,
          360,
          kit.WHITE,
        );
        return { metrics, pixels: surface.getCanvas().readPixels(0, 0, info(kit, 360, 100)) };
      } finally {
        surface.dispose();
        text.dispose();
        fonts.dispose();
      }
    };
    try {
      for (const weight of [200, 400, 700]) {
        const native = render(owner.kit, weight),
          browser = render(web, weight);
        expect(native.metrics.height).toBe(browser.metrics.height);
        expect(native.metrics.baseline).toBe(browser.metrics.baseline);
        expect(native.metrics.width).toBeCloseTo(browser.metrics.width, 4);
        expect(native.pixels).toEqual(browser.pixels);
      }
    } finally {
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest(
  "native direct paints, clips, layers and paths match actual CanvasKit primitive raster",
  async () => {
    const owner = createNativeSkia(library!);
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    function draw(kit: SkiaApi) {
      const surface = kit.MakeSurface(64, 64)!;
      const p = new kit.Paint();
      const c = surface.getCanvas();
      try {
        c.clear(kit.TRANSPARENT);
        p.setColor(kit.Color4f(0.123, 0.456, 0.789, 0.8));
        expect(p.getColor()).toEqual(kit.Color4f(0.123, 0.456, 0.789, 0.8));
        p.setAntiAlias(false);
        c.save();
        c.clipRect(kit.LTRBRect(4, 4, 60, 60), kit.ClipOp.Intersect, false);
        c.drawRect(kit.XYWHRect(0, 0, 32, 32), p);
        c.translate(8, 8);
        c.drawCircle(32, 32, 12, p);
        c.restore();
        const path = kit.Path.MakeFromSVGString("M 4 48 L 20 48 L 20 60 Z")!;
        c.drawPath(path, p);
        path.delete();
        const layer = new kit.Paint();
        layer.setAlphaf(0.5);
        c.saveLayer(layer);
        c.drawRect(kit.XYWHRect(32, 4, 16, 16), p);
        c.restore();
        layer.delete();
        return c.readPixels(0, 0, info(kit, 64, 64));
      } finally {
        p.delete();
        surface.dispose();
      }
    }
    try {
      expect(draw(owner.kit)).toEqual(draw(web));
    } finally {
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest("native stroke miter matches CanvasKit acute joins at limits 2 and 10", async () => {
  const owner = createNativeSkia(library!);
  const web = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  function draw(kit: SkiaApi, limit: number) {
    const surface = kit.MakeSurface(96, 96)!;
    const paint = new kit.Paint();
    const path = kit.Path.MakeFromSVGString("M 30 80 L 48 32 L 66 80")!;
    try {
      paint.setColor(kit.BLACK);
      paint.setStyle(kit.PaintStyle.Stroke);
      paint.setStrokeWidth(10);
      paint.setStrokeMiter(limit);
      surface.getCanvas().clear(kit.TRANSPARENT);
      surface.getCanvas().drawPath(path, paint);
      return surface.getCanvas().readPixels(0, 0, info(kit, 96, 96));
    } finally {
      path.delete();
      paint.delete();
      surface.dispose();
    }
  }
  try {
    const low = draw(owner.kit, 2),
      high = draw(owner.kit, 10);
    expect(low).not.toEqual(high);
    expect(low).toEqual(draw(web, 2));
    expect(high).toEqual(draw(web, 10));
    const paint = new owner.kit.Paint();
    expect(() => paint.setStrokeMiter(NaN)).toThrow("invalid stroke miter");
    expect(() => paint.setStrokeMiter(-1)).toThrow("invalid stroke miter");
    paint.delete();
  } finally {
    owner.dispose();
  }
});

nativeTest(
  "native wrappers reject foreign and disposed resources and retain paint dependencies",
  () => {
    const a = createNativeSkia(library!),
      b = createNativeSkia(library!);
    const p = new a.kit.Paint(),
      foreign = new b.kit.Paint();
    const surface = a.kit.MakeSurface(8, 8)!;
    try {
      expect(() => surface.getCanvas().drawRect(a.kit.XYWHRect(0, 0, 8, 8), foreign)).toThrow(
        "Foreign",
      );
      const shader = a.kit.Shader.MakeLinearGradient(
        [0, 0],
        [8, 0],
        [a.kit.BLACK, a.kit.WHITE],
        null,
        a.kit.TileMode.Clamp,
      );
      p.setShader(shader);
      shader.delete();
      surface.getCanvas().drawRect(a.kit.XYWHRect(0, 0, 8, 8), p);
      p.delete();
      p.delete();
      expect(() => p.setAlphaf(0.5)).toThrow("disposed");
      const canvas = surface.getCanvas();
      surface.dispose();
      expect(() => canvas.clear(a.kit.WHITE)).toThrow("disposed");
    } finally {
      a.dispose();
      b.dispose();
    }
  },
);

gpuTest(
  "native Metal exact frame receipt handles failure, resize and dependent GPU resources",
  async () => {
    const owner = createNativeSkia(library!);
    try {
      for (const stage of [1, 2, 3, 4])
        expect(() => owner.createWindow(80, 80, stage)).toThrow("injected");
      const window = owner.createWindow(1024, 720);
      expect(window.poll().geometry.surfacePixels).toEqual({ width: 2048, height: 1440 });
      for (let i = 0; i < 4; i++) {
        const geometry = window.poll().geometry;
        const frame = window.acquireFrame(geometry);
        try {
          frame.surface.getCanvas().clear(owner.kit.Color(20, 40, 60));
          const display = frame.surface
            .getCanvas()
            .makeSurface({ ...info(owner.kit, 20, 20), alphaType: owner.kit.AlphaType.Premul })!;
          display.getCanvas().clear(owner.kit.WHITE);
          const image = display.makeImageSnapshot();
          display.dispose();
          frame.surface.getCanvas().drawImage(image, 5, 5);
          image.delete();
          frame.present();
          expect(() => frame.present()).toThrow();
        } finally {
          frame.release();
          frame.release();
        }
        await Bun.sleep(20);
      }
      const frame = window.acquireFrame(window.poll().geometry);
      const c = frame.surface.getCanvas();
      c.clear(owner.kit.WHITE);
      const dispose = frame.surface.dispose.bind(frame.surface);
      frame.surface.dispose = () => {
        throw new Error("injected release failure");
      };
      expect(() => frame.release()).toThrow("injected release failure");
      expect(() => window.dispose()).toThrow("active frame");
      frame.surface.dispose = dispose;
      frame.release();
      expect(() => c.clear(owner.kit.BLACK)).toThrow();
      const resized = window.acquireFrame(window.poll().geometry);
      window.resize(1000, 700);
      await Bun.sleep(30);
      expect(() => resized.present()).toThrow("stale");
      resized.release();
      const deadline = performance.now() + 2000;
      while (
        (window.poll().completed < 4 || window.poll().presentedAt === 0) &&
        performance.now() < deadline
      )
        await Bun.sleep(5);
      expect(window.poll().completed).toBe(4);
      expect(window.poll().submitted).toBe(4);
      expect(window.poll().presentedAt).toBeGreaterThan(0);
      expect(window.poll().presentedAt).toBeLessThanOrEqual(window.poll().nativeNow);
      await Bun.sleep(40);
      expect(window.poll().submitted).toBe(4);
      window.dispose();
      const second = owner.createWindow(80, 80);
      second.dispose();
      expect(owner.resources).toBe(0);
    } finally {
      owner.dispose();
    }
  },
);

nativeTest("CoreText fallback is opt-in and preserves supplied-font glyphs and ownership", () => {
  const strict = createNativeSkia(library!);
  const desktop = createNativeSkia(library!, undefined, { systemFontFallback: true });
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const inspect = (owner: ReturnType<typeof createNativeSkia>, system: boolean) => {
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ mono: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const surface = owner.kit.MakeSurface(360, 64)!;
    const style = { family: "mono", size: 20, lineHeight: 1.4, nowrap: true } as const;
    try {
      surface.getCanvas().clear(owner.kit.TRANSPARENT);
      text.draw(surface.getCanvas(), "Authored café e\u0301", style, 0, 0, 360, owner.kit.WHITE);
      const supplied = surface.getCanvas().readPixels(0, 0, info(owner.kit, 360, 64));
      if (system) {
        for (const value of ["😀", "仮名", "中文", "العربية", "👩‍👩‍👧‍👦"]) {
          const shape = text.editingLayout(value, style, 360);
          try {
            expect(shape.width).toBeGreaterThan(0);
            const strut = text.editingLayout("", style, 360);
            try {
              expect(shape.height).toBe(strut.height);
            } finally {
              strut.dispose();
            }
            shape.draw(surface.getCanvas(), 0, 0);
          } finally {
            shape.dispose();
          }
        }
      } else {
        // Without OS fallback the characters still lay out (as boxes).
        const shape = text.editingLayout("😀仮", style, 360);
        try {
          expect(shape.width).toBeGreaterThan(0);
        } finally {
          shape.dispose();
        }
      }
      return supplied;
    } finally {
      surface.dispose();
      text.dispose();
      fonts.dispose();
    }
  };
  try {
    expect(inspect(desktop, true)).toEqual(inspect(strict, false));
    expect(desktop.resources).toBe(0);
    expect(strict.resources).toBe(0);
  } finally {
    desktop.dispose();
    strict.dispose();
  }
  expect(desktop.resources).toBe(0);
  expect(strict.resources).toBe(0);
});

nativeTest(
  "native visual line metrics match CanvasKit UTF-16 boundaries and geometry",
  async () => {
    const owner = createNativeSkia(library!);
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    const shape = (kit: SkiaApi, value: string, width: number) => {
      const fonts = kit.TypefaceFontProvider.Make();
      fonts.registerFont(face, "metrics");
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(
        new kit.ParagraphStyle({ textStyle: { fontFamilies: ["metrics"], fontSize: 14 } }),
        fonts,
      );
      try {
        builder.addText(value + "\u200b");
        const paragraph = builder.build();
        try {
          paragraph.layout(width);
          const lines = paragraph.getLineMetrics();
          expect(lines).toHaveLength(paragraph.getNumberOfLines());
          const glyphs = lines.flatMap((line) =>
            [0, 1, width / 2, width - 1, width + 2].map((x) => {
              const info = paragraph.getClosestGlyphInfoAtCoordinate(
                x,
                line.baseline - line.ascent / 2,
              );
              return info
                ? {
                    range: info.graphemeClusterTextRange,
                    bounds: Array.from(info.graphemeLayoutBounds),
                    direction: info.dir.value,
                    ellipsis: info.isEllipsis,
                  }
                : null;
            }),
          );
          return { lines, glyphs };
        } finally {
          paragraph.delete();
        }
      } finally {
        builder.delete();
        fonts.delete();
      }
    };
    try {
      for (const value of [
        "",
        "alpha beta gamma delta\r\nlast\n",
        "café e\u0301 😀 following words",
        "one\n\ntwo\n",
      ]) {
        for (const width of [40, 90, 240]) {
          const actual = shape(owner.kit, value, width);
          const expected = shape(web, value, width);
          expect(actual).toEqual(expected);
          for (const line of actual.lines) {
            expect(line.startIndex).toBeLessThanOrEqual(value.length + 1);
            expect(line.endIncludingNewline).toBeLessThanOrEqual(value.length + 1);
          }
        }
      }
    } finally {
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest(
  "named system families require opt-in and preserve styles under isolated aliases",
  () => {
    const strict = createNativeSkia(library!);
    const desktop = createNativeSkia(library!, undefined, { systemFontFallback: true });
    const denied = strict.kit.TypefaceFontProvider.Make();
    const fonts = desktop.kit.TypefaceFontProvider.Make();
    const kit = desktop.kit;
    const measure = (family: string, bold: boolean, italic: boolean) => {
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(
        new kit.ParagraphStyle({
          textStyle: {
            fontFamilies: [family],
            fontSize: 24,
            fontStyle: {
              weight: bold ? kit.FontWeight.Bold : kit.FontWeight.Normal,
              slant: italic ? kit.FontSlant.Italic : kit.FontSlant.Upright,
            },
          },
        }),
        fonts,
      );
      try {
        builder.addText("Argument hints, serif paragraphs, and AV kerning.");
        const paragraph = builder.build();
        try {
          paragraph.layout(2000);
          expect(paragraph.unresolvedCodepoints()).toEqual([]);
          return paragraph.getLongestLine();
        } finally {
          paragraph.delete();
        }
      } finally {
        builder.delete();
      }
    };
    try {
      expect(() => denied.registerSystemFamily!("Times New Roman", "serif")).toThrow(
        "requires opt-in",
      );
      expect(denied.countFamilies()).toBe(0);
      expect(fonts.registerSystemFamily!("Yore Missing Font 73c34fa6", "missing")).toBe(false);
      expect(fonts.countFamilies()).toBe(0);
      expect(() => fonts.registerSystemFamily!("Times New Roman", "bad\0alias")).toThrow("Invalid");
      expect(fonts.registerSystemFamily!("Times New Roman", "document-serif")).toBe(true);
      expect(fonts.countFamilies()).toBe(1);
      expect(() => fonts.registerSystemFamily!("Arial", "document-serif")).toThrow(
        "already registered",
      );
      expect(fonts.countFamilies()).toBe(1);
      const widths: number[] = [];
      for (const [bold, italic] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const width = measure("document-serif", bold!, italic!);
        expect(width).toBe(measure("Times New Roman", bold!, italic!));
        widths.push(width);
      }
      expect(new Set(widths).size).toBe(4);
    } finally {
      fonts.delete();
      denied.delete();
      desktop.dispose();
      strict.dispose();
    }
    expect(desktop.resources).toBe(0);
    expect(strict.resources).toBe(0);
  },
);

nativeTest("native CSS colors resolve concrete values and reject unknown expressions", () => {
  const owner = createNativeSkia(library!);
  try {
    for (const [value, channels] of [
      ["aliceblue", [240, 248, 255, 255]],
      ["rebeccapurple", [102, 51, 153, 255]],
      ["rgb(100% 0% 50% / 25%)", [255, 0, 127.5, 63.75]],
      ["hsl(120deg 100% 25% / .5)", [0, 127.5, 0, 127.5]],
      ["#1234", [17, 34, 51, 68]],
    ] as const) {
      const actual = owner.kit.parseColorString(value);
      for (let i = 0; i < 4; i++) expect(actual[i]).toBeCloseTo(channels[i] / 255, 6);
    }
    for (const value of ["not-a-color", "currentColor", "var(--color)", "color(display-p3 1 0 0)"])
      expect(() => owner.kit.parseColorString(value)).toThrow();
  } finally {
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "native paragraph base direction matches CanvasKit punctuation ordering and carets",
  async () => {
    const owner = createNativeSkia(library!);
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    const inspect = (kit: SkiaApi, direction: "ltr" | "rtl") => {
      const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }));
      const text = new SkiaParagraphText(kit, fonts);
      const source = "abc 123!";
      const shape = text.editingLayout(
        source,
        { family: "ui", size: 20, lineHeight: 1.4, direction },
        400,
      );
      try {
        return {
          carets: Array.from({ length: source.length + 1 }, (_, index) => shape.caret(index, 1)),
          punctuation: shape
            .ranges(7, 8)
            .map(({ dir, ...rect }) => ({ ...rect, direction: dir.value })),
        };
      } finally {
        shape.dispose();
        text.dispose();
        fonts.dispose();
      }
    };
    try {
      for (const direction of ["ltr", "rtl"] as const) {
        const reference = inspect(web, direction);
        expect(inspect(owner.kit, direction)).toEqual(reference);
        expect(reference.punctuation[0]!.direction).toBe(direction === "rtl" ? 0 : 1);
        if (direction === "rtl")
          expect(reference.punctuation[0]!.left).toBeLessThan(reference.carets[0]!.left);
        else expect(reference.punctuation[0]!.left).toBeGreaterThan(reference.carets[0]!.left);
      }
    } finally {
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);
