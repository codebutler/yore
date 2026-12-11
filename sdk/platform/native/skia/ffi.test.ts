import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { required as requireFixture, requiredProperty } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createNativeSkia, NativeSkiaDeviceLost, type NativeGpuFrameTiming } from "./ffi.ts";
import type { SkiaApi, SkiaCanvas, SkiaPicture } from "../../renderer/skia-api.ts";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { NativeFontCollection } from "../../renderer/native-font-collection.ts";
import { SkiaParagraphText } from "../../renderer/skia-paragraph.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../renderer/skia-renderer.ts";
import { glyphFilterBoundsSupported } from "../../renderer/skia-painter.ts";
import { setPaintTraceEnabled, type PaintTraceFrame } from "../../renderer/skia-paint-trace.ts";
import { themePalette } from "../../theme-palette.ts";
import { Box } from "../../../gui/internal/widgets/box.ts";
import { Text } from "../../../gui/internal/widgets/text.ts";
import { Color } from "../../../std/color.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

nativeTest(
  "native normal wrapping matches CanvasKit and browser-measured Unicode word breaks",
  async () => {
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:26: expected library"));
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
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:93: expected library"));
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
      const surface = requireFixture(
        kit.MakeSurface(360, 100),
        "ffi.test.ts:106: expected kit.MakeSurface(360, 100)",
      );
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
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:145: expected library"));
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    function draw(kit: SkiaApi) {
      const surface = requireFixture(
        kit.MakeSurface(64, 64),
        "ffi.test.ts:151: expected kit.MakeSurface(64, 64)",
      );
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
        const path = requireFixture(
          kit.Path.MakeFromSVGString("M 4 48 L 20 48 L 20 60 Z"),
          'ffi.test.ts:165: expected kit.Path.MakeFromSVGString("M 4 48 L 20 48 L 20 60 Z")',
        );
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
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:190: expected library"));
  const web = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  function draw(kit: SkiaApi, limit: number) {
    const surface = requireFixture(
      kit.MakeSurface(96, 96),
      "ffi.test.ts:196: expected kit.MakeSurface(96, 96)",
    );
    const paint = new kit.Paint();
    const path = requireFixture(
      kit.Path.MakeFromSVGString("M 30 80 L 48 32 L 66 80"),
      'ffi.test.ts:198: expected kit.Path.MakeFromSVGString("M 30 80 L 48 32 L 66 80")',
    );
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
    expect(() => {
      paint.setStrokeMiter(NaN);
    }).toThrow("invalid stroke miter");
    expect(() => {
      paint.setStrokeMiter(-1);
    }).toThrow("invalid stroke miter");
    paint.delete();
  } finally {
    owner.dispose();
  }
});

nativeTest(
  "native wrappers reject foreign and disposed resources and retain paint dependencies",
  () => {
    const a = createNativeSkia(requireFixture(library, "ffi.test.ts:231: expected library")),
      b = createNativeSkia(requireFixture(library, "ffi.test.ts:232: expected library"));
    const p = new a.kit.Paint(),
      foreign = new b.kit.Paint();
    const surface = requireFixture(
      a.kit.MakeSurface(8, 8),
      "ffi.test.ts:235: expected a.kit.MakeSurface(8, 8)",
    );
    try {
      expect(() => {
        surface.getCanvas().drawRect(a.kit.XYWHRect(0, 0, 8, 8), foreign);
      }).toThrow("Foreign");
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
      expect(() => {
        p.setAlphaf(0.5);
      }).toThrow("disposed");
      const canvas = surface.getCanvas();
      surface.dispose();
      expect(() => {
        canvas.clear(a.kit.WHITE);
      }).toThrow("disposed");
    } finally {
      a.dispose();
      b.dispose();
    }
  },
);

nativeTest(
  "native byte inputs retain offset views, sparse array conversion and encoded buffers",
  () => {
    const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
    const kit = owner.kit;
    try {
      const sparse: number[] = [];
      sparse.length = 4;
      sparse[0] = 255;
      sparse[3] = 255;
      const sources: Array<number[] | Uint8Array | Uint8ClampedArray> = [
        sparse,
        [511, 0, 0, 255],
        new Uint8Array([9, 255, 0, 0, 255, 9]).subarray(1, 5),
        new Uint8ClampedArray([9, 255, 0, 0, 255, 9]).subarray(1, 5),
      ];
      const surface = requireFixture(kit.MakeSurface(1, 1), "Expected 1x1 surface");
      for (const source of sources) {
        const image = requireFixture(
          kit.MakeImage(info(kit, 1, 1), source, 4),
          "Expected source image",
        );
        surface.getCanvas().drawImage(image, 0, 0);
        expect(surface.getCanvas().readPixels(0, 0, info(kit, 1, 1))).toEqual(
          new Uint8Array([255, 0, 0, 255]),
        );
        const encoded = requireFixture(image.encodeToBytes(), "Expected encoded image bytes");
        const decoded = requireFixture(
          kit.MakeImageFromEncoded(encoded.slice().buffer),
          "Expected decoded image",
        );
        expect(decoded.width()).toBe(1);
        decoded.delete();
        image.delete();
      }
    } finally {
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest("lifted native resources keep private owner identity and per-owner constructors", () => {
  const a = createNativeSkia(requireFixture(library, "Native Skia library required")),
    b = createNativeSkia(requireFixture(library, "Native Skia library required"));
  try {
    expect(a.kit.Paint).not.toBe(b.kit.Paint);
    expect(a.kit.PictureRecorder).not.toBe(b.kit.PictureRecorder);
    expect(a.kit.ParagraphStyle).not.toBe(b.kit.ParagraphStyle);
    const surface = requireFixture(a.kit.MakeSurface(8, 8), "Expected owned surface");
    const foreignSurface = requireFixture(b.kit.MakeSurface(8, 8), "Expected foreign surface");
    expect(() => a.effects.buffer(foreignSurface.getCanvas(), new Float32Array())).toThrow(
      "Foreign Skia resource",
    );
    const PictureRecorder = requireFixture(
      b.kit.PictureRecorder,
      "Expected PictureRecorder constructor",
    );
    const recorder = new PictureRecorder();
    recorder.beginRecording(b.kit.XYWHRect(0, 0, 8, 8));
    const picture = recorder.finishRecordingAsPicture();
    expect(() => {
      surface.getCanvas().drawPicture(picture);
    }).toThrow("Foreign Skia picture");
    const fonts = b.kit.TypefaceFontProvider.Make();
    const builder = b.kit.ParagraphBuilder.MakeFromFontProvider(
      new b.kit.ParagraphStyle({}),
      fonts,
    );
    const paragraph = builder.build();
    paragraph.layout(8);
    expect(() => {
      surface.getCanvas().drawParagraph(paragraph, 0, 0);
    }).toThrow("Foreign Skia resource");
    // A public handle shadow cannot change the runtime-private owner brand.
    Object.defineProperty(paragraph, "handle", { value: 0 });
    expect(() => {
      surface.getCanvas().drawParagraph(paragraph, 0, 0);
    }).toThrow("Foreign Skia resource");
    expect(b.resourceKinds).toMatchObject({ Surface: 1, Paragraph: 1 });
    paragraph.delete();
    expect(() => paragraph.getHeight()).toThrow("disposed");
  } finally {
    a.dispose();
    b.dispose();
  }
  expect(a.resources).toBe(0);
  expect(b.resources).toBe(0);
});

gpuTest(
  "native Metal exact frame receipt handles failure, resize and dependent GPU resources",
  async () => {
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:266: expected library"));
    try {
      for (const stage of [1, 2, 3, 4])
        expect(() => owner.createWindow(80, 80, stage)).toThrow("injected");
      // The direct path: each frame's surface is its receipt, ended at
      // release (the output texture's outlives its frames).
      const previous = process.env.YORE_METAL_OUTPUT_TEXTURE;
      process.env.YORE_METAL_OUTPUT_TEXTURE = "0";
      let window: ReturnType<typeof owner.createWindow>;
      try {
        window = owner.createWindow(1024, 720);
      } finally {
        if (previous === undefined) delete process.env.YORE_METAL_OUTPUT_TEXTURE;
        else process.env.YORE_METAL_OUTPUT_TEXTURE = previous;
      }
      expect(window.poll().geometry.surfacePixels).toEqual({ width: 2048, height: 1440 });
      for (let i = 0; i < 4; i++) {
        const geometry = window.poll().geometry;
        const frame = window.acquireFrame(geometry);
        try {
          frame.surface.getCanvas().clear(owner.kit.Color(20, 40, 60));
          const display = requireFixture(
            frame.surface
              .getCanvas()
              .makeSurface({ ...info(owner.kit, 20, 20), alphaType: owner.kit.AlphaType.Premul }),
            "ffi.test.ts:287: expected frame.surface .getCanvas() .makeSurface({ ...info(owner.kit, 20, 20), alphaType: owner.kit.AlphaType.Premul })",
          );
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
      expect(() => {
        frame.release();
      }).toThrow("injected release failure");
      expect(() => {
        window.dispose();
      }).toThrow("active frame");
      frame.surface.dispose = dispose;
      frame.release();
      expect(() => {
        c.clear(owner.kit.BLACK);
      }).toThrow();
      const resized = window.acquireFrame(window.poll().geometry);
      window.resize(1000, 700);
      await Bun.sleep(30);
      expect(() => resized.present()).toThrow("stale");
      resized.release();
      const deadline = performance.now() + 2000;
      while (window.poll().completed < 4 && performance.now() < deadline) await Bun.sleep(5);
      expect(window.poll().completed).toBe(4);
      expect(window.poll().submitted).toBe(4);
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

gpuTest("native Metal reports when a presented frame reached the screen", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts: expected library"));
  try {
    // The direct path: each frame draws straight into its drawable.
    const previous = process.env.YORE_METAL_OUTPUT_TEXTURE;
    process.env.YORE_METAL_OUTPUT_TEXTURE = "0";
    let window: ReturnType<typeof owner.createWindow>;
    try {
      window = owner.createWindow(320, 240);
    } finally {
      if (previous === undefined) delete process.env.YORE_METAL_OUTPUT_TEXTURE;
      else process.env.YORE_METAL_OUTPUT_TEXTURE = previous;
    }
    for (let i = 0; i < 4; i++) {
      const frame = window.acquireFrame(window.poll().geometry);
      try {
        frame.surface.getCanvas().clear(owner.kit.Color(20, 40, 60 + i));
        frame.present();
      } finally {
        frame.release();
      }
      await Bun.sleep(20);
    }
    // Metal answers every drawable: presented, with its time, or dropped,
    // with presentedTime 0.
    const deadline = performance.now() + 2000;
    let status = window.poll();
    while (
      status.presentedAt === 0 &&
      (status.droppedPresents ?? 0) < 4 &&
      performance.now() < deadline
    ) {
      await Bun.sleep(5);
      status = window.poll();
    }
    if (status.presentedAt === 0 && status.droppedPresents === 4)
      throw new Error(
        "Metal dropped all 4 drawables (presentedTime 0), so no frame reached a screen: " +
          "the session is locked, the display asleep or the window occluded. " +
          "This test needs an unlocked, awake display.",
      );
    if (status.presentedAt === 0)
      throw new Error(
        `no frame reported presented after 2 s: submitted ${String(status.submitted)}, ` +
          `completed ${String(status.completed)}, dropped ${String(status.droppedPresents)}`,
      );
    expect(status.presentedAt).toBeLessThanOrEqual(status.nativeNow);
    window.dispose();
    expect(owner.resources).toBe(0);
  } finally {
    owner.dispose();
  }
});

nativeTest("CoreText fallback is opt-in and preserves supplied-font glyphs and ownership", () => {
  const strict = createNativeSkia(requireFixture(library, "ffi.test.ts:343: expected library"));
  const desktop = createNativeSkia(
    requireFixture(library, "ffi.test.ts:344: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const inspect = (owner: ReturnType<typeof createNativeSkia>, system: boolean) => {
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ mono: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const surface = requireFixture(
      owner.kit.MakeSurface(360, 64),
      "ffi.test.ts:351: expected owner.kit.MakeSurface(360, 64)",
    );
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
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:404: expected library"));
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
    const strict = createNativeSkia(requireFixture(library, "ffi.test.ts:478: expected library"));
    const desktop = createNativeSkia(
      requireFixture(library, "ffi.test.ts:479: expected library"),
      undefined,
      { systemFontFallback: true },
    );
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
      expect(() =>
        requiredProperty(
          denied,
          "registerSystemFamily",
          "Native fixture requires registerSystemFamily",
        ).registerSystemFamily("Times New Roman", "serif"),
      ).toThrow("requires opt-in");
      expect(denied.countFamilies()).toBe(0);
      expect(
        requiredProperty(
          fonts,
          "registerSystemFamily",
          "Native fixture requires registerSystemFamily",
        ).registerSystemFamily("Yore Missing Font 73c34fa6", "missing"),
      ).toBe(false);
      expect(fonts.countFamilies()).toBe(0);
      expect(() =>
        requiredProperty(
          fonts,
          "registerSystemFamily",
          "Native fixture requires registerSystemFamily",
        ).registerSystemFamily("Times New Roman", "bad\0alias"),
      ).toThrow("Invalid");
      expect(
        requiredProperty(
          fonts,
          "registerSystemFamily",
          "Native fixture requires registerSystemFamily",
        ).registerSystemFamily("Times New Roman", "document-serif"),
      ).toBe(true);
      expect(fonts.countFamilies()).toBe(1);
      expect(() =>
        requiredProperty(
          fonts,
          "registerSystemFamily",
          "Native fixture requires registerSystemFamily",
        ).registerSystemFamily("Arial", "document-serif"),
      ).toThrow("already registered");
      expect(fonts.countFamilies()).toBe(1);
      const widths: number[] = [];
      for (const [bold, italic] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const width = measure("document-serif", bold, italic);
        expect(width).toBe(measure("Times New Roman", bold, italic));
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
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:549: expected library"));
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
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:572: expected library"));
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
        expect(reference.punctuation[0].direction).toBe(direction === "rtl" ? 0 : 1);
        if (direction === "rtl")
          expect(reference.punctuation[0].left).toBeLessThan(reference.carets[0].left);
        else expect(reference.punctuation[0].left).toBeGreaterThan(reference.carets[0].left);
      }
    } finally {
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

// SkPicture recording (frame-cost Task 3b): display-list roots cache natively.
const pictureTest =
  library && process.platform === "darwin" && process.arch === "arm64" ? test : test.skip;
const gf22 = () =>
  new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url))).buffer;

pictureTest("a recorded picture replays pixel-identical to direct drawing", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:625: expected library"));
  const kit = owner.kit;
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: gf22() }));
  const pixels = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) pixels.set([i % 256, (i * 7) % 256, 200, 255], i * 4);
  const image = requireFixture(
    kit.MakeImage(info(kit, 16, 16), pixels, 16 * 4),
    "ffi.test.ts:630: expected kit.MakeImage(info(kit, 16, 16), pixels, 16 * 4)",
  );
  // Rects, a clip (Difference, as #drawAroundAnimating uses), an image, a
  // paragraph and a text shadow.
  const scene = (canvas: SkiaCanvas) => {
    const paint = new kit.Paint();
    try {
      paint.setColor(kit.Color(30, 90, 200, 1));
      canvas.drawRect(kit.XYWHRect(4, 4, 100, 50), paint);
      canvas.save();
      canvas.clipRect(kit.XYWHRect(20, 10, 30, 30), kit.ClipOp.Difference, false);
      paint.setColor(kit.Color(220, 40, 40, 0.6));
      canvas.drawRect(kit.XYWHRect(10, 0, 70, 60), paint);
      canvas.restore();
      canvas.drawImageRectOptions(
        image,
        kit.XYWHRect(0, 0, 16, 16),
        kit.XYWHRect(110, 8, 32, 32),
        kit.FilterMode.Linear,
        kit.MipmapMode.None,
        null,
      );
      paint.setColor(kit.BLACK);
      text.draw(canvas, "Picture parity", { family: "ui", size: 18 }, 6, 64, 150, paint);
      paint.setColor(kit.Color(10, 120, 10, 1));
      text.draw(
        canvas,
        "Shadowed",
        {
          family: "ui",
          size: 18,
          textShadow: { offsetX: 1, offsetY: 2, blur: 2, color: { token: "accent", opacity: 1 } },
          resolvedTextShadow: kit.Color(0, 0, 0, 0.5),
        },
        6,
        90,
        150,
        paint,
      );
    } finally {
      paint.delete();
    }
  };
  const read = (draw: (canvas: SkiaCanvas) => void) => {
    const surface = requireFixture(
      kit.MakeSurface(160, 120),
      "ffi.test.ts:673: expected kit.MakeSurface(160, 120)",
    );
    try {
      const canvas = surface.getCanvas();
      canvas.clear(kit.WHITE);
      draw(canvas);
      const pixels = canvas.readPixels(0, 0, info(kit, 160, 120));
      // An opaque surface reads the same premultiplied (damageVerify's
      // scratch comparisons read Premul).
      expect(
        canvas.readPixels(0, 0, { ...info(kit, 160, 120), alphaType: kit.AlphaType.Premul }),
      ).toEqual(pixels);
      return pixels;
    } finally {
      surface.dispose();
    }
  };
  try {
    expect(kit.PictureRecorder).toBeDefined();
    const recorder = new (requireFixture(
      kit.PictureRecorder,
      "ffi.test.ts:691: expected kit.PictureRecorder",
    ))();
    let recording: SkiaCanvas;
    let picture: SkiaPicture;
    try {
      recording = recorder.beginRecording(kit.LTRBRect(-1e6, -1e6, 1e6, 1e6));
      scene(recording);
      picture = recorder.finishRecordingAsPicture();
    } finally {
      recorder.delete();
    }
    try {
      // Nothing is left but the picture: the recorder owned its canvas.
      expect(owner.resourceKinds).toMatchObject({ Picture: 1 });
      expect(owner.resourceKinds.Canvas).toBeUndefined();
      expect(owner.resourceKinds.PictureRecorder).toBeUndefined();
      expect(() => {
        recording.clear(kit.BLACK);
      }).toThrow("disposed");
      expect(
        requiredProperty(
          picture,
          "approximateBytesUsed",
          "Native fixture requires approximateBytesUsed",
        ).approximateBytesUsed(),
      ).toBeGreaterThan(0);
      const direct = requireFixture(read(scene), "ffi.test.ts:708: expected read(scene)");
      // The paragraphs really drew: dark ink in each text band.
      const ink = (top: number, bottom: number) => {
        let n = 0;
        for (let y = top; y < bottom; y++)
          for (let x = 0; x < 160; x++) if (direct[(y * 160 + x) * 4] < 128) n++;
        return n;
      };
      expect(ink(64, 88)).toBeGreaterThan(40);
      expect(ink(90, 118)).toBeGreaterThan(40);
      expect(
        read((canvas) => {
          requiredProperty(
            canvas,
            "drawPicture",
            "Native fixture requires drawPicture",
          ).drawPicture(picture);
        }),
      ).toEqual(direct);
      // Replayed under a translate and a Difference clip, as a display list
      // drawn around an animating node is.
      const around = (canvas: SkiaCanvas, body: (canvas: SkiaCanvas) => void) => {
        canvas.translate(3, 5);
        canvas.save();
        canvas.clipRect(kit.XYWHRect(40, 20, 50, 30), kit.ClipOp.Difference, false);
        body(canvas);
        canvas.restore();
      };
      expect(
        read((canvas) => {
          around(canvas, (c) => {
            requiredProperty(c, "drawPicture", "Native fixture requires drawPicture").drawPicture(
              picture,
            );
          });
        }),
      ).toEqual(
        read((canvas) => {
          around(canvas, scene);
        }),
      );
    } finally {
      picture.delete();
    }
  } finally {
    image.delete();
    text.dispose();
    owner.dispose();
  }
});

pictureTest("getTotalMatrix reflects translate and scale", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:742: expected library"));
  const kit = owner.kit;
  const surface = requireFixture(
    kit.MakeSurface(8, 8),
    "ffi.test.ts:744: expected kit.MakeSurface(8, 8)",
  );
  try {
    const canvas = surface.getCanvas();
    expect(
      requiredProperty(
        canvas,
        "getTotalMatrix",
        "Native fixture requires getTotalMatrix",
      ).getTotalMatrix(),
    ).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    canvas.save();
    canvas.translate(3, 4);
    canvas.scale(2, 2);
    expect(
      requiredProperty(
        canvas,
        "getTotalMatrix",
        "Native fixture requires getTotalMatrix",
      ).getTotalMatrix(),
    ).toEqual([2, 0, 3, 0, 2, 4, 0, 0, 1]);
    expect(glyphFilterBoundsSupported(canvas)).toBe(true);
    canvas.rotate(90, 0, 0);
    expect(glyphFilterBoundsSupported(canvas)).toBe(false);
    canvas.restore();
    expect(
      requiredProperty(
        canvas,
        "getTotalMatrix",
        "Native fixture requires getTotalMatrix",
      ).getTotalMatrix(),
    ).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    // A recording canvas reports its own matrix, from identity.
    const recorder = new (requireFixture(
      kit.PictureRecorder,
      "ffi.test.ts:758: expected kit.PictureRecorder",
    ))();
    const recording = recorder.beginRecording(kit.LTRBRect(0, 0, 8, 8));
    recording.translate(5, 6);
    expect(
      requiredProperty(
        recording,
        "getTotalMatrix",
        "Native fixture requires getTotalMatrix",
      ).getTotalMatrix(),
    ).toEqual([1, 0, 5, 0, 1, 6, 0, 0, 1]);
    recorder.finishRecordingAsPicture().delete();
    recorder.delete();
  } finally {
    surface.dispose();
    owner.dispose();
  }
});

pictureTest("picture delete is idempotent-safe and frees", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:771: expected library"));
  const kit = owner.kit;
  try {
    const before = owner.resources;
    const recorder = new (requireFixture(
      kit.PictureRecorder,
      "ffi.test.ts:775: expected kit.PictureRecorder",
    ))();
    const first = recorder.beginRecording(kit.LTRBRect(0, 0, 10, 10));
    expect(owner.resourceKinds).toMatchObject({ PictureRecorder: 1, Canvas: 1 });
    first.clear(kit.WHITE);
    const a = recorder.finishRecordingAsPicture();
    // The recorder records again; its first canvas stays finished.
    const second = recorder.beginRecording(kit.LTRBRect(0, 0, 10, 10));
    expect(() => {
      first.clear(kit.BLACK);
    }).toThrow();
    second.clear(kit.BLACK);
    const b = recorder.finishRecordingAsPicture();
    expect(() => recorder.finishRecordingAsPicture()).toThrow("not begun");
    expect(owner.resourceKinds).toMatchObject({ PictureRecorder: 1, Picture: 2 });
    expect(owner.resourceKinds.Canvas).toBeUndefined();
    a.delete();
    a.delete();
    expect(() =>
      requiredProperty(
        a,
        "approximateBytesUsed",
        "Native fixture requires approximateBytesUsed",
      ).approximateBytesUsed(),
    ).toThrow("disposed");
    // The other picture is untouched by its sibling's release.
    expect(
      requiredProperty(
        b,
        "approximateBytesUsed",
        "Native fixture requires approximateBytesUsed",
      ).approximateBytesUsed(),
    ).toBeGreaterThan(0);
    expect(() => {
      const surface = requireFixture(
        kit.MakeSurface(4, 4),
        "ffi.test.ts:794: expected kit.MakeSurface(4, 4)",
      );
      try {
        requiredProperty(
          surface.getCanvas(),
          "drawPicture",
          "Native fixture requires drawPicture",
        ).drawPicture(a);
      } finally {
        surface.dispose();
      }
    }).toThrow("disposed");
    // An unfinished recording is released with its recorder.
    recorder.beginRecording(kit.LTRBRect(0, 0, 10, 10));
    recorder.delete();
    recorder.delete();
    expect(owner.resources).toBe(before + 1);
    // The owner's dispose releases a picture nobody deleted.
    expect(owner.resourceKinds).toEqual({ Picture: 1 });
  } finally {
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

pictureTest("a display-list root is reused on its second frame through the native kit", () => {
  setPaintTraceEnabled(true);
  const traceGlobal = () =>
    requireFixture(
      (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } })
        .yoreSkiaPaint,
      "ffi.test.ts:817: expected (globalThis as { yoreSkiaPaint?: { frames(): PaintTraceFrame[]; reset(): void } }) .yoreSkiaPaint",
    );
  traceGlobal().reset();
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:820: expected library"));
  const text = new SkiaText(owner.kit, singleFaceFontAssets({ ui: gf22() }));
  // The same tree painted by the native kit, and by the native kit with its
  // PictureRecorder hidden (the direct paint every native root used to take).
  const paint = (kit: SkiaApi, frames: number) => {
    const surface = requireFixture(
      kit.MakeSurface(200, 80),
      "ffi.test.ts:825: expected kit.MakeSurface(200, 80)",
    );
    const renderer = new SkiaWidgetRenderer();
    const root = new Box()
      .w(200)
      .h(80)
      .child(new Text("Native list"))
      .child(new Box().w(8).h(8).background(Color.accent));
    const mounted = widgetKernel(root).mount(renderer, {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: false,
      clock: { now: () => 0 },
      environment: {
        typography: { family: "ui" as const, size: 14 },
        metrics: {
          viewportWidth: 200,
          viewportHeight: 80,
          containingWidth: 200,
          containingHeight: 80,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.id);
    try {
      const shots = [];
      for (let i = 0; i < frames; i++) {
        tree.flush();
        surface.getCanvas().clear(kit.WHITE);
        renderer.draw(tree);
        shots.push(surface.getCanvas().readPixels(0, 0, info(kit, 200, 80)));
      }
      return shots;
    } finally {
      mounted.dispose();
      surface.dispose();
    }
  };
  const outcomes = () =>
    traceGlobal()
      .frames()
      .map((frame) => frame.paints.map((p) => p.outcome));
  try {
    const [first, second] = paint(owner.kit, 2);
    expect(outcomes()).toEqual([["recorded"], ["reused"]]);
    expect(second).toEqual(first);
    traceGlobal().reset();
    const [direct] = paint({ ...owner.kit, PictureRecorder: undefined }, 1);
    expect(outcomes()).toEqual([["direct:caching-off"]]);
    expect(first).toEqual(direct);
  } finally {
    text.dispose();
    owner.dispose();
    traceGlobal().reset();
    setPaintTraceEnabled(false);
  }
});

// GPU time per frame (GPU-drag-idle Task 1). Each test opens a real window,
// so it runs only where the Metal host exists.
const gpuTimeSupported = !!library && process.platform === "darwin" && process.arch === "arm64";
const gpuTimeTest = gpuTimeSupported ? test : test.skip;
if (!gpuTimeSupported)
  console.info(
    "[ffi.test] native GPU-time tests skipped: they need YORE_SKIA_FFI_LIBRARY on darwin arm64",
  );

/** A Metal host made with the opt-in GPU-time instrument on
 * (`YORE_SKIA_GPU_TIME=1`, read when the host is created). */
function timedWindow(owner: ReturnType<typeof createNativeSkia>) {
  const previous = process.env.YORE_SKIA_GPU_TIME;
  process.env.YORE_SKIA_GPU_TIME = "1";
  try {
    return owner.createWindow(1024, 720);
  } finally {
    if (previous === undefined) delete process.env.YORE_SKIA_GPU_TIME;
    else process.env.YORE_SKIA_GPU_TIME = previous;
  }
}

/** Presents one frame drawn by `draw` and resolves with the GPU timing the
 * host reports for exactly that frame. */
async function timedFrame(
  window: ReturnType<ReturnType<typeof createNativeSkia>["createWindow"]>,
  draw: (canvas: SkiaCanvas) => void,
) {
  const frame = window.acquireFrame(window.poll().geometry);
  const id = frame.id;
  try {
    draw(frame.surface.getCanvas());
    frame.present();
  } finally {
    frame.release();
  }
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    const status = window.poll();
    const timing = status.gpuFrames?.find((f) => f.frame === id);
    if (timing) return { status, timing };
    await Bun.sleep(2);
  }
  throw new Error(`no GPU timing for frame ${String(id)}`);
}

gpuTimeTest("native poll reports gpuFrameMs > 0 after a drawn frame", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:935: expected library"));
  try {
    const window = timedWindow(owner);
    try {
      const { status, timing } = await timedFrame(window, (canvas) => {
        canvas.clear(owner.kit.Color(20, 40, 60));
      });
      expect(status.gpuFrameMs).toBeGreaterThan(0);
      expect(timing.frameMs).toBeGreaterThan(0);
      // The GPU's own work fits inside the frame's span.
      expect(timing.busyMs).toBeGreaterThan(0);
      expect(timing.busyMs).toBeLessThanOrEqual(timing.frameMs + 1e-6);
      expect(timing.idleGapMs).toBeGreaterThanOrEqual(0);
      expect(timing.tailMs).toBeGreaterThanOrEqual(0);
      expect(timing.tailMs).toBeLessThanOrEqual(timing.frameMs + 1e-6);
    } finally {
      window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTimeTest("gpuFrameMs of a heavier frame exceeds a trivial frame's", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:959: expected library"));
  const kit = owner.kit;
  try {
    const window = timedWindow(owner);
    const { width, height } = window.poll().geometry.surfacePixels;
    const paint = new kit.Paint();
    try {
      const rects = (count: number) => (canvas: SkiaCanvas) => {
        canvas.clear(kit.WHITE);
        for (let i = 0; i < count; i++) {
          // Translucent, so no draw can be dropped as overdrawn.
          paint.setColor(kit.Color((i * 37) % 256, (i * 91) % 256, 200, 0.5));
          canvas.drawRect(kit.XYWHRect(0, 0, width, height), paint);
        }
      };
      // Best of three each: the least-disturbed sample of either kind.
      const best = async (count: number) => {
        let frame = Infinity,
          busy = Infinity;
        for (let i = 0; i < 3; i++) {
          const { timing } = await timedFrame(window, rects(count));
          frame = Math.min(frame, timing.frameMs);
          busy = Math.min(busy, timing.busyMs);
        }
        return { frame, busy };
      };
      await best(1); // warm the pipelines
      const trivial = await best(1);
      const heavy = await best(200);
      expect(heavy.frame).toBeGreaterThan(trivial.frame * 2);
      expect(heavy.busy).toBeGreaterThan(trivial.busy * 2);
    } finally {
      paint.delete();
      window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

// Review Focus 3: two frames in flight. The second frame's marker is
// committed while the GPU still runs the first frame's work, so it starts
// late; neither its busy time nor its span may include the first frame's.
gpuTimeTest(
  "a frame presented while the previous is still on the GPU counts only its own work",
  async () => {
    const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1005: expected library"));
    const kit = owner.kit;
    try {
      const window = timedWindow(owner);
      const { width, height } = window.poll().geometry.surfacePixels;
      const paint = new kit.Paint();
      try {
        const present = (count: number) => {
          const frame = window.acquireFrame(window.poll().geometry);
          try {
            const canvas = frame.surface.getCanvas();
            canvas.clear(kit.WHITE);
            for (let i = 0; i < count; i++) {
              paint.setColor(kit.Color((i * 37) % 256, 90, 200, 0.5));
              canvas.drawRect(kit.XYWHRect(0, 0, width, height), paint);
            }
            frame.present();
            return frame.id;
          } finally {
            frame.release();
          }
        };
        await timedFrame(window, (canvas) => {
          canvas.clear(kit.WHITE);
        }); // warm up
        const results = new Map<
          number,
          { frameMs: number; busyMs: number; buffers: number; lateSpans: number }
        >();
        for (let attempt = 0; attempt < 3; attempt++) {
          const heavy = present(300);
          const light = present(0); // committed with `heavy` still on the GPU
          const deadline = performance.now() + 3000;
          while (!results.has(light) && performance.now() < deadline) {
            for (const f of window.poll().gpuFrames ?? []) results.set(f.frame, f);
            await Bun.sleep(2);
          }
          const h = requireFixture(
              results.get(heavy),
              "ffi.test.ts:1037: expected results.get(heavy)",
            ),
            l = requireFixture(results.get(light), "ffi.test.ts:1038: expected results.get(light)");
          // One flush per frame: one Skia buffer each, none moved to the other frame.
          expect([h.buffers, l.buffers, h.lateSpans, l.lateSpans]).toEqual([1, 1, 0, 0]);
          expect(h.busyMs).toBeGreaterThan(5);
          expect(l.busyMs).toBeLessThan(h.busyMs / 4);
          expect(l.frameMs).toBeLessThan(h.busyMs / 2);
        }
      } finally {
        paint.delete();
        window.dispose();
      }
    } finally {
      owner.dispose();
    }
  },
);

gpuTimeTest("without YORE_SKIA_GPU_TIME the host measures no GPU time", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1056: expected library"));
  const previous = process.env.YORE_SKIA_GPU_TIME;
  delete process.env.YORE_SKIA_GPU_TIME;
  try {
    const window = owner.createWindow(1024, 720);
    try {
      for (let i = 0; i < 3; i++) {
        const frame = window.acquireFrame(window.poll().geometry);
        frame.surface.getCanvas().clear(owner.kit.WHITE);
        frame.present();
        frame.release();
      }
      const deadline = performance.now() + 2000;
      while (window.poll().completed < 3 && performance.now() < deadline) await Bun.sleep(5);
      const status = window.poll();
      expect(status.completed).toBe(3);
      expect([status.gpuTimedFrames, status.gpuFrameMs, status.gpuFrames]).toEqual([0, 0, []]);
    } finally {
      window.dispose();
    }
  } finally {
    if (previous !== undefined) process.env.YORE_SKIA_GPU_TIME = previous;
    owner.dispose();
  }
});

// The attribution itself, over scripted arrivals (no window).
gpuTimeTest("a span completing after its frame was measured is counted in the next frame", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1084: expected library"));
  try {
    const ms = (x: number) => 1 + x / 1000; // host seconds
    const near = (value: number, expected: number) => {
      expect(value).toBeCloseTo(expected, 6);
    };
    const [first, second] = owner.gpuTimeReplay([
      // Frame 1 (present committed at 0.6) is measured before its Skia
      // buffer's completed handler ran.
      ["frame", 1, ms(0), ms(0), ms(3.5), ms(4), ms(0.5), ms(0.6)],
      ["span", ms(0.2), ms(1), ms(3)], // frame 1's buffer, arriving late
      ["span", ms(10.2), ms(10.5), ms(13)], // frame 2's, starting before its marker
      ["frame", 2, ms(11), ms(11), ms(13.5), ms(14), ms(10.5), ms(10.6)],
    ]);
    expect(first).toMatchObject({ frame: 1, buffers: 0, lateSpans: 0 });
    near(first.busyMs, 0.5); // its present buffer only
    expect(second).toMatchObject({ frame: 2, buffers: 1, lateSpans: 1 });
    // The window opens at frame 2's buffer (10.5), not its marker (11).
    near(second.frameMs, 3.5);
    // Own buffer 2.5 + present 0.5 in the window, + frame 1's late 2 ms.
    near(second.busyMs, 5);
    near(second.idleGapMs, 0.5);
    // Two frames in flight: frame 4's drawing (created after frame 3's
    // present was committed) finishes before frame 3's present does. Each
    // frame keeps its own buffer, whatever order the GPU ends them in, and
    // nothing is counted twice: frame 4's span is clipped to start where
    // frame 3's work ended (a span includes queueing behind earlier work).
    const [, third, fourth] = owner.gpuTimeReplay([
      ["frame", 1, ms(0), ms(0), ms(0.5), ms(1), ms(0.1), ms(0.2)],
      ["span", ms(2), ms(3), ms(9)], // frame 3's heavy buffer
      ["span", ms(5.5), ms(6), ms(7)], // frame 4's light buffer
      ["frame", 3, ms(3), ms(3), ms(9), ms(9.5), ms(4), ms(5)],
      ["frame", 4, ms(6), ms(6), ms(9.5), ms(10), ms(5.8), ms(5.9)],
    ]);
    expect(third).toMatchObject({ frame: 3, buffers: 1, lateSpans: 0 });
    near(third.busyMs, 6.5);
    expect(fourth).toMatchObject({ frame: 4, buffers: 1, lateSpans: 0 });
    near(fourth.busyMs, 0.5); // its present: its buffer ended inside frame 3's work
    near(fourth.frameMs, 0.5);
  } finally {
    owner.dispose();
  }
});

// The persistent output texture (output damage Task 9). Each test opens a
// real window, so it runs only where the Metal host exists (skipped with the
// GPU-time tests' reason above).
/** A Metal host made with `YORE_METAL_OUTPUT_TEXTURE` set to `mode` (read
 * when the host is created), and optionally the GPU-time instrument. */
function outputWindow(
  owner: ReturnType<typeof createNativeSkia>,
  mode: "0" | "1",
  options: { gpuTime?: boolean; stage?: number } = {},
) {
  const saved = {
    texture: process.env.YORE_METAL_OUTPUT_TEXTURE,
    gpu: process.env.YORE_SKIA_GPU_TIME,
  };
  process.env.YORE_METAL_OUTPUT_TEXTURE = mode;
  if (options.gpuTime) process.env.YORE_SKIA_GPU_TIME = "1";
  else delete process.env.YORE_SKIA_GPU_TIME;
  try {
    return owner.createWindow(320, 240, options.stage ?? 0);
  } finally {
    for (const [key, value] of [
      ["YORE_METAL_OUTPUT_TEXTURE", saved.texture],
      ["YORE_SKIA_GPU_TIME", saved.gpu],
    ] as const)
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
  }
}
/** RGBA of the surface pixel at (x, y), read through the frame's own canvas. */
function pixelAt(kit: SkiaApi, canvas: SkiaCanvas, x: number, y: number) {
  return Array.from(canvas.readPixels(x, y, info(kit, 1, 1)) as Uint8Array);
}

gpuTimeTest("metal output texture: first frame age 0, then 1, resize 0", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1160: expected library"));
  const kit = owner.kit;
  const paint = new kit.Paint();
  try {
    const window = outputWindow(owner, "1");
    try {
      expect(window.poll().outputTexture).toBe(true);
      const first = window.acquireFrame(window.poll().geometry);
      const surface = first.surface;
      expect(first.bufferAge).toBe(0);
      surface.getCanvas().clear(kit.Color(200, 0, 0));
      expect(first.present()).toBe(true);
      first.release();
      // The next frame draws on the same surface object (the renderer keys
      // its previous frame by it), which still holds the first frame.
      const second = window.acquireFrame(window.poll().geometry);
      expect(second.bufferAge).toBe(1);
      expect(second.surface).toBe(surface);
      expect(second.id).not.toBe(first.id);
      const canvas = second.surface.getCanvas();
      expect(pixelAt(kit, canvas, 5, 5)).toEqual([200, 0, 0, 255]);
      paint.setColor(kit.Color(0, 0, 220));
      canvas.drawRect(kit.XYWHRect(100, 100, 10, 10), paint);
      expect(
        second.present({
          kind: "rects",
          rects: [{ left: 100, top: 100, right: 110, bottom: 110, width: 10, height: 10 }],
        }),
      ).toBe(true);
      second.release();
      // A frame released unpresented (nothing to show) keeps the age: the
      // environment, which knows whether it drew, makes the next frame full.
      const idle = window.acquireFrame(window.poll().geometry);
      expect(idle.bufferAge).toBe(1);
      const idleCanvas = idle.surface.getCanvas();
      expect(pixelAt(kit, idleCanvas, 5, 5)).toEqual([200, 0, 0, 255]);
      expect(pixelAt(kit, idleCanvas, 105, 105)).toEqual([0, 0, 220, 255]);
      const submitted = window.poll().submitted;
      // Empty damage presents nothing.
      expect(idle.present({ kind: "rects", rects: [] })).toBe(true);
      expect(window.poll().submitted).toBe(submitted);
      idle.release();
      // A resize is a new texture: a new surface, at age 0.
      window.resize(360, 260);
      const deadline = performance.now() + 3000;
      let geometry = window.poll().geometry;
      while (geometry.geometry.width !== 360 && performance.now() < deadline) {
        await Bun.sleep(10);
        geometry = window.poll().geometry;
      }
      expect(geometry.geometry.width).toBe(360);
      const resized = window.acquireFrame(geometry);
      expect(resized.bufferAge).toBe(0);
      expect(resized.surface).not.toBe(surface);
      expect(resized.surface.width()).toBe(geometry.surfacePixels.width);
      resized.surface.getCanvas().clear(kit.WHITE);
      expect(resized.present()).toBe(true);
      resized.release();
      const after = window.acquireFrame(window.poll().geometry);
      expect(after.bufferAge).toBe(1);
      expect(after.surface).toBe(resized.surface);
      after.release();
    } finally {
      window.dispose();
    }
    // The output surface was the window's: nothing is left behind.
    expect(owner.resources).toBe(1); // the paint
  } finally {
    paint.delete();
    owner.dispose();
  }
});

gpuTimeTest("metal direct path: every frame is age 0 on a fresh surface", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1234: expected library"));
  try {
    const window = outputWindow(owner, "0");
    try {
      expect(window.poll().outputTexture).toBe(false);
      const surfaces = [];
      for (let i = 0; i < 3; i++) {
        const frame = window.acquireFrame(window.poll().geometry);
        expect(frame.bufferAge).toBe(0);
        surfaces.push(frame.surface);
        frame.surface.getCanvas().clear(owner.kit.WHITE);
        expect(frame.present()).toBe(true);
        frame.release();
      }
      expect(new Set(surfaces).size).toBe(3);
    } finally {
      window.dispose();
    }
    expect(owner.resources).toBe(0);
  } finally {
    owner.dispose();
  }
});

// The host's test hooks (failure stage 5, metal.mm `ys_host_test`): a dropped
// drawable, a failed acquire and a lost device, injected on demand.
/** An output-texture host with its test hooks on. */
function hookedWindow(owner: ReturnType<typeof createNativeSkia>) {
  const window = outputWindow(owner, "1", { stage: 5 });
  const hooks = window.testHooks;
  if (!hooks) throw new Error("stage 5 made no test hooks");
  return { window, hooks };
}
/** Waits for every submitted present to complete. */
async function settled(window: ReturnType<ReturnType<typeof createNativeSkia>["createWindow"]>) {
  const deadline = performance.now() + 3000;
  while (window.poll().inFlight > 0 && performance.now() < deadline) await Bun.sleep(2);
  expect(window.poll().inFlight).toBe(0);
}

gpuTimeTest("a host without the test stage has no test hooks", () => {
  const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
  try {
    const window = outputWindow(owner, "1");
    try {
      expect(window.testHooks).toBeUndefined();
    } finally {
      window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTimeTest(
  "a present with no drawable is skipped, keeps age 1, and the next shows it",
  async () => {
    const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
    const kit = owner.kit;
    try {
      const { window, hooks } = hookedWindow(owner);
      try {
        hooks.dropNextDrawable();
        const first = window.acquireFrame(window.poll().geometry);
        expect(first.bufferAge).toBe(0);
        first.surface.getCanvas().clear(kit.Color(200, 0, 0));
        const submitted = window.poll().submitted;
        expect(first.present()).toBe(false);
        first.release();
        const skipped = window.poll();
        expect(skipped.skippedPresents).toBe(1);
        expect(skipped.submitted).toBe(submitted); // no present buffer
        // Nothing reached a drawable.
        expect(() => hooks.drawablePixel(5, 5)).toThrow("no drawable presented");
        // The texture holds the complete frame: the next acquire is age 1 on
        // the same surface, and a full present shows it.
        const second = window.acquireFrame(window.poll().geometry);
        expect(second.bufferAge).toBe(1);
        expect(second.surface).toBe(first.surface);
        expect(pixelAt(kit, second.surface.getCanvas(), 5, 5)).toEqual([200, 0, 0, 255]);
        expect(second.present()).toBe(true);
        second.release();
        expect(window.poll().submitted).toBe(submitted + 1);
        expect(window.poll().skippedPresents).toBe(1);
        await settled(window);
        expect(hooks.drawablePixel(5, 5)).toEqual([200, 0, 0, 255]);
        expect(hooks.drawablePixel(300, 200)).toEqual([200, 0, 0, 255]);
      } finally {
        window.dispose();
      }
    } finally {
      owner.dispose();
    }
  },
);

gpuTimeTest("a failed acquire releases the output handle it made", () => {
  const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
  const kit = owner.kit;
  try {
    const { window, hooks } = hookedWindow(owner);
    let disposed = false;
    try {
      hooks.failNextAcquire();
      expect(() => window.acquireFrame(window.poll().geometry)).toThrow("injected acquire failure");
      // The next acquire makes a new handle over the kept texture, at age 0.
      const frame = window.acquireFrame(window.poll().geometry);
      expect(frame.bufferAge).toBe(0);
      frame.surface.getCanvas().clear(kit.WHITE);
      expect(frame.present()).toBe(true);
      frame.release();
      // The failed acquire's handle no longer holds the host.
      window.dispose();
      disposed = true;
    } finally {
      if (!disposed) window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTimeTest("a failed first acquire leaves nothing holding the host", () => {
  const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
  try {
    const { window, hooks } = hookedWindow(owner);
    hooks.failNextAcquire();
    expect(() => window.acquireFrame(window.poll().geometry)).toThrow("injected acquire failure");
    window.dispose(); // throws "host has live GPU resources" if the handle leaked
  } finally {
    owner.dispose();
  }
});

gpuTimeTest("a lost device makes frames unavailable, never age 1 on a dead texture", () => {
  const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
  const kit = owner.kit;
  try {
    const { window, hooks } = hookedWindow(owner);
    try {
      for (let i = 0; i < 2; i++) {
        const frame = window.acquireFrame(window.poll().geometry);
        frame.surface.getCanvas().clear(kit.WHITE);
        expect(frame.present()).toBe(true);
        frame.release();
      }
      // Lost while a frame is out: its present is unavailable too.
      const out = window.acquireFrame(window.poll().geometry);
      expect(out.bufferAge).toBe(1);
      hooks.abandonContext();
      expect(() => out.present()).toThrow(NativeSkiaDeviceLost);
      out.release();
      expect(() => window.acquireFrame(window.poll().geometry)).toThrow(NativeSkiaDeviceLost);
      expect(() => window.acquireFrame(window.poll().geometry)).toThrow(NativeSkiaDeviceLost);
      window.poll(); // the window itself carries on
    } finally {
      window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

// The texture's present copies it into the drawable on the present buffer,
// so the frame's GPU time includes the copy (`gpuBusyMs`), and the marker is
// still committed at acquire, before Skia records anything.
gpuTimeTest("metal output texture frames are timed with their copy", async () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1262: expected library"));
  try {
    const window = outputWindow(owner, "1", { gpuTime: true });
    try {
      await timedFrame(window, (canvas) => {
        canvas.clear(owner.kit.WHITE);
      }); // warm up
      for (let i = 0; i < 3; i++) {
        const { timing } = await timedFrame(window, (canvas) => {
          canvas.clear(owner.kit.Color(i * 40, 90, 200));
        });
        expect(timing).toMatchObject({ buffers: 1, lateSpans: 0 });
        expect(timing.busyMs).toBeGreaterThan(0);
        expect(timing.busyMs).toBeLessThanOrEqual(timing.frameMs + 1e-6);
      }
    } finally {
      window.dispose();
    }
    // A frame that draws nothing records no Skia work, so its GPU time is
    // the present's copy alone: measurable with the output texture (the copy
    // is a GPU pass of its own), and nothing without (the drawable presents
    // as it is). The copy counts if and only if every empty frame with the
    // texture has busy time of its own with no Skia buffer (so the present
    // buffer's span is all of it), and the first is far above the second. No
    // absolute floor: a fast GPU copies 640x480 in microseconds.
    //
    // The warm-up frame's Skia buffer may complete after that frame was
    // measured; it then lands in the next frame as a late span. One empty
    // frame after the warm-up takes it, and is not sampled. A late span
    // that still arrives is the warm-up's, not the copy's: such a sample
    // keeps its own checks but stays out of the median.
    const emptyBusy = async (mode: "0" | "1") => {
      const probe = outputWindow(owner, mode, { gpuTime: true });
      try {
        await timedFrame(probe, (canvas) => {
          canvas.clear(owner.kit.WHITE);
        }); // warm up
        await timedFrame(probe, () => {}); // settles a late warm-up span
        const samples: NativeGpuFrameTiming[] = [];
        for (let i = 0; i < 5; i++) samples.push((await timedFrame(probe, () => {})).timing);
        return samples;
      } finally {
        probe.dispose();
      }
    };
    const median = (samples: NativeGpuFrameTiming[]) => {
      const own = samples.filter((t) => t.lateSpans === 0);
      expect(own.length).toBeGreaterThanOrEqual(3);
      return requireFixture(
        own.map((t) => t.busyMs).sort((a, b) => a - b)[Math.floor(own.length / 2)],
        "Expected median sample",
      );
    };
    const copies = await emptyBusy("1");
    for (const timing of copies) {
      expect(timing.buffers).toBe(0);
      expect(timing.busyMs).toBeGreaterThan(0); // the present buffer's span: the copy
    }
    const withCopy = median(copies);
    const without = median(await emptyBusy("0"));
    expect(withCopy).toBeGreaterThan(without * 5);
  } finally {
    owner.dispose();
  }
});

// A frame the attribution refuses (presentEnd < lastBusyEnd: its present ended
// before the previous frame's GPU work did, so it has no window) passes its
// spans to the next measured frame, where they count in `buffers` only: they
// lie before that frame's window opens (the previous frame's busy end), so
// none of their time is in its `busyMs`, and they are not late spans.
gpuTimeTest("a frame with no window passes its spans to the next frame", () => {
  const owner = createNativeSkia(requireFixture(library, "Native Skia library required"));
  try {
    const ms = (x: number) => 1 + x / 1000;
    const rows = owner.gpuTimeReplay([
      ["frame", 1, ms(0), ms(0), ms(3.5), ms(4), ms(0.5), ms(0.6)],
      ["span", ms(1), ms(2), ms(2.5)], // frame 2's
      ["frame", 2, ms(2), ms(2), ms(2.8), ms(3), ms(1.5), ms(1.6)], // ends before 4: refused
      ["span", ms(10), ms(11), ms(12)], // frame 3's
      ["frame", 3, ms(10.5), ms(10.5), ms(12), ms(12.5), ms(11), ms(11.1)],
    ]);
    expect(rows.map((r) => r.frame)).toEqual([1, 3]);
    expect(rows[1]).toMatchObject({ frame: 3, buffers: 2, lateSpans: 0 });
    // Frame 3's own buffer (1 ms) and its present (0.5 ms); frame 2's span
    // (2–2.5) ended before frame 1's work did (4), so it adds nothing.
    expect(requireFixture(rows[1], "Expected third replay row").busyMs).toBeCloseTo(1.5, 6);
  } finally {
    owner.dispose();
  }
});

// A present skipped for want of a drawable sends no present buffer: that
// frame is never measured, and its Skia buffer is counted in the next
// measured frame (created after the previous measured present), not lost.
gpuTimeTest("a skipped present's Skia buffer counts in the next measured frame", () => {
  const owner = createNativeSkia(requireFixture(library, "ffi.test.ts:1287: expected library"));
  try {
    const ms = (x: number) => 1 + x / 1000;
    const near = (value: number, expected: number) => {
      expect(value).toBeCloseTo(expected, 6);
    };
    const [, next] = owner.gpuTimeReplay([
      ["frame", 1, ms(0), ms(0), ms(1.5), ms(2), ms(0.5), ms(0.6)],
      ["span", ms(3), ms(4), ms(5)], // frame 2's, whose present was skipped
      ["span", ms(10), ms(11), ms(12)], // frame 3's
      // Frame 3's present: the whole-texture copy, 1.5 ms.
      ["frame", 3, ms(10.5), ms(10.5), ms(12), ms(13.5), ms(11), ms(11.1)],
    ]);
    expect(next).toMatchObject({ frame: 3, buffers: 2, lateSpans: 0 });
    // Both buffers (1 + 1) and the copy (1.5).
    near(next.busyMs, 3.5);
  } finally {
    owner.dispose();
  }
});

nativeTest(
  "native resource diagnostics use stable kinds rather than constructor reflection",
  () => {
    const owner = createNativeSkia(requireFixture(library, "native resource kind library"));
    const Paint = owner.kit.Paint;
    const descriptor = Object.getOwnPropertyDescriptor(Paint, "name");
    try {
      Object.defineProperty(Paint, "name", { value: "MinifiedPaint" });
      const paint = new Paint();
      Object.defineProperty(paint, "constructor", {
        get() {
          throw new Error("resource diagnostics must not read constructors");
        },
      });
      expect(owner.resourceKinds).toEqual({ Paint: 1 });
      paint.delete();
      expect(owner.resourceKinds).toEqual({});
    } finally {
      if (descriptor) Object.defineProperty(Paint, "name", descriptor);
      owner.dispose();
    }
  },
);
