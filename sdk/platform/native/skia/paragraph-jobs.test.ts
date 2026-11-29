import { requiredProperty as requiredFixtureProperty } from "../../../std/testing/required.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { RichDocumentSource } from "../../renderer/rich-document-source.ts";
import { SkiaRichPresentation } from "../../renderer/skia-rich-presentation.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SkiaEditorParagraphs } from "../../renderer/skia-editor-paragraphs.ts";
import { SkiaRichParagraph } from "../../renderer/skia-rich-paragraph.ts";
import { SkiaRichDocument } from "../../renderer/skia-rich-document.ts";
import type { RichParagraphSource } from "../../renderer/rich-paragraph-source.ts";
import { richBlockFlow, type RichBlockFlow } from "../../renderer/rich-block-flow.ts";
import { parseRichHtml } from "../../renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../renderer/rich-text-policy.ts";
import { resolveRichTextMetrics } from "../../renderer/rich-text-metrics.ts";
import { parseRichFontFamilies, resolveRichFontStack } from "../../renderer/rich-text-families.ts";
import { richCssColor } from "../../renderer/rich-css-color.ts";
import { richStyleFlow } from "../../renderer/rich-style-flow.ts";
import { parseRichStyle } from "../../renderer/rich-text-style.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { SkiaParagraphText, type StyledParagraphPaint } from "../../renderer/skia-paragraph.ts";
import { NativeFontCollection } from "../../renderer/native-font-collection.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
const face = new Uint8Array(
  readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
).buffer;

nativeTest(
  "normal rich wrapping preserves overflowing words without changing editor wrapping",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:32: expected library"),
    );
    const text = new SkiaText(owner.kit, singleFaceFontAssets({ ui: face }));
    const style = { family: "ui", size: 14, lineHeight: 1.5 } as const;
    try {
      const baseline = owner.resources;
      const normal = await text.editingLayoutAsync({
        value: "unbreakable",
        style: { ...style, wordBreak: "normal" },
        width: 10,
      });
      expect(normal.getLineMetrics().length).toBe(1);
      expect(normal.width).toBeGreaterThan(10);
      normal.dispose();
      expect(owner.resources).toBe(baseline);
      const editor = await text.editingLayoutAsync({
        value: "unbreakable",
        style: style,
        width: 10,
      });
      expect(editor.getLineMetrics().length).toBeGreaterThan(1);
      editor.dispose();
      const paragraph = await text.editingLayoutAsync({
        value: "one two three",
        style: { ...style, wordBreak: "normal" },
        width: 55,
      });
      expect(paragraph.getLineMetrics().length).toBeGreaterThan(1);
      paragraph.dispose();
    } finally {
      await text.layoutsSettled();
      text.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest(
  "native rich vertical navigation visits every soft-wrapped row at trailing affinity",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:68: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const root = parseRichHtml(
      "<p>alpha beta gamma delta epsilon zeta eta theta</p><p></p><p>last</p>",
      wordProcessorPolicy(() => false),
    ).root;
    const source = new RichDocumentSource(
      richBlockFlow(root, () => false),
      () => false,
    );
    let layout: SkiaRichDocument | undefined;
    try {
      layout = await SkiaRichDocument.prepare(
        text,
        source.paragraphs.map(({ source }) => ({
          source: source.text,
          hardBreaks: source.hardBreaks,
          style: { family: "ui", size: 20 } as const,
          color: owner.kit.BLACK,
          ranges: [],
          whitespace: "normal" as const,
          gapBefore: 8,
          insetLeft: 4,
          insetRight: 4,
        })),
        100,
        null,
        new AbortController().signal,
        source,
      );
      // Deliberately beyond each line's right edge. Returning a wrap offset
      // without upstream affinity would skip the immediately following row.
      let current = { point: { path: [0, 0], offset: 0 }, x: 1000, affinity: 1 as -1 | 1 };
      const tops: number[] = [layout.treeCaret(current.point).top];
      const edge = layout.treeBoundary(current.point, "line", 1);
      expect(edge.point.offset).toBeGreaterThan(0);
      expect(edge.point.offset).toBeLessThan(source.paragraphs[0].source.text.length);
      expect(layout.treeCaret(edge.point, edge.affinity).top).toBe(tops[0]);
      const start = layout.treeBoundary(edge.point, "line", -1, edge.affinity);
      expect(start.point).toEqual(current.point);
      expect(layout.treeBoundary(current.point, "paragraph", 1).point).toEqual({
        path: [0, 0],
        offset: source.paragraphs[0].source.text.length,
      });
      expect(layout.treeBoundary(current.point, "document", 1).point).toEqual({
        path: [2, 0],
        offset: 4,
      });
      expect(layout.treeBoundary({ path: [1], offset: 0 }, "paragraph", 1).point).toEqual({
        path: [1],
        offset: 0,
      });
      let trailing = 0;
      for (let count = 0; count < 30; count++) {
        const next = layout.treeVertical(current.point, 1, current.x, current.affinity);
        const top = layout.treeCaret(next.point, next.affinity).top;
        if (top === tops.at(-1)) break;
        expect(top).toBeGreaterThan(
          requireFixture(tops.at(-1), "paragraph-jobs.test.ts:126: expected tops.at(-1)"),
        );
        expect(next.x).toBe(1000);
        if (next.affinity === -1) trailing++;
        tops.push(top);
        current = { ...next, point: { ...next.point, path: [...next.point.path] } };
      }
      expect(tops.length).toBeGreaterThan(6);
      expect(trailing).toBeGreaterThan(0);
      expect(current.point).toEqual({ path: [2, 0], offset: 4 });
      for (let index = tops.length - 2; index >= 0; index--) {
        const previous = layout.treeVertical(current.point, -1, current.x, current.affinity);
        expect(layout.treeCaret(previous.point, previous.affinity).top).toBe(tops[index]);
        current = { ...previous, point: { ...previous.point, path: [...previous.point.path] } };
      }
    } finally {
      layout?.dispose();
      text.dispose();
      fonts.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest("native rich font metrics preserve point sizes and computed line height", async () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:151: expected library"),
  );
  const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
  const text = new SkiaParagraphText(owner.kit, fonts);
  const metrics = resolveRichTextMetrics(
    { size: 14, lineHeight: 1.5 },
    parseRichStyle("font:12pt/150% serif"),
    {
      rootSize: 16,
      absoluteSizes: {
        "xx-small": 9,
        "x-small": 10,
        small: 13,
        medium: 16,
        large: 18,
        "x-large": 24,
        "xx-large": 32,
        "xxx-large": 48,
      },
    },
  );
  try {
    const rich = await SkiaRichParagraph.prepare(
      text,
      "first second",
      { family: "ui", ...metrics },
      70,
      owner.kit.BLACK,
      [],
      null,
      new AbortController().signal,
    );
    const reference = text.editingLayout(
      "first second",
      { family: "ui", size: 16, lineHeight: { unit: "px", value: 24 } },
      70,
    );
    try {
      expect(rich.height).toBe(reference.height);
      expect(rich.width).toBe(reference.width);
      for (const offset of [0, 5, 6, 12])
        expect(rich.caret(offset)).toEqual(reference.caret(offset, 1));
    } finally {
      rich.dispose();
      reference.dispose();
    }
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "native rich tree boundaries preserve forced lines and terminal BR insertion",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:208: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const root = parseRichHtml(
      "<p>a<br>b<br></p><p><br></p>",
      wordProcessorPolicy(() => false),
    ).root;
    const collect = (flow: RichBlockFlow): RichParagraphSource[] =>
      flow.kind === "paragraph" ? [flow.source] : flow.children.flatMap(collect);
    const sources = collect(richBlockFlow(root, () => false));
    const style = { family: "ui", size: 16 } as const;
    try {
      const layout = await SkiaRichDocument.prepare(
        text,
        sources.map((source) => ({
          source: source.text,
          hardBreaks: source.hardBreaks,
          whitespace: "normal" as const,
          style,
          color: owner.kit.BLACK,
          ranges: [],
          gapBefore: 0,
          insetLeft: 0,
          insetRight: 0,
        })),
        300,
        null,
        new AbortController().signal,
      );
      const reference = text.editingLayout("a\nb", style, 300);
      const emptyReference = text.editingLayout("", style, 300);
      try {
        const caret = layout.caret({
          block: 0,
          offset: sources[0].offset({ path: [0, 2], offset: 1 }),
        });
        const expected = reference.caret(3, 1);
        expect(caret.top).toBe(expected.top);
        expect(caret.left).toBe(expected.left);
        const hit = layout.hit(caret.left, caret.top + caret.height / 2);
        expect(hit).toEqual({ block: 0, offset: 3 });
        expect(sources[hit.block].point(hit.offset)).toEqual({ path: [0, 2], offset: 1 });
        const empty = layout.caret({ block: 1, offset: 0 });
        expect(layout.hit(empty.left, empty.top + empty.height / 2)).toEqual({
          block: 1,
          offset: 0,
        });
        expect(empty.top).toBe(reference.height + emptyReference.caret(0, 1).top);
      } finally {
        layout.dispose();
        reference.dispose();
        emptyReference.dispose();
      }
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest(
  "native rich document positions empty blocks and retires partial preparation",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:274: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const plans = ["first", "", "third"].map((source) => ({
      source,
      style: { family: "ui", size: 16 } as const,
      color: owner.kit.BLACK,
      ranges: [],
      whitespace: "normal" as const,
      gapBefore: 10,
      insetLeft: 5,
      insetRight: 5,
    }));
    try {
      const layout = await SkiaRichDocument.prepare(
        text,
        plans,
        300,
        null,
        new AbortController().signal,
      );
      try {
        const empty = layout.caret({ block: 1, offset: 0 });
        expect(layout.hit(empty.left, empty.top + empty.height / 2)).toEqual({
          block: 1,
          offset: 0,
        });
        expect(layout.ranges({ block: 0, offset: 0 }, { block: 2, offset: 2 })).toContainEqual(
          empty,
        );
      } finally {
        layout.dispose();
      }
      expect(text.resourceCount).toBe(0);
      const failure = { reason: "second paragraph failed" };
      let calls = 0;
      const failing = {
        editingLayoutAsync: async (...args: Parameters<typeof text.editingLayoutAsync>) => {
          // Retain the original failure value in this propagation/cleanup regression.
          // oxlint-disable-next-line typescript/only-throw-error
          if (++calls === 2) throw failure;
          return text.editingLayoutAsync(...args);
        },
      };
      const pending = SkiaRichDocument.prepare(
        failing,
        plans,
        300,
        null,
        new AbortController().signal,
      );
      expect(await pending.catch((error: unknown) => error)).toBe(failure);
      expect(calls).toBe(2);
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest(
  "native rich paragraph maps source whitespace and retires cancelled shaping",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:338: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const style = { family: "ui", size: 16 } as const;
    try {
      const rich = await SkiaRichParagraph.prepare(
        text,
        "  alpha \t beta  ",
        style,
        400,
        owner.kit.BLACK,
        [],
        null,
        new AbortController().signal,
      );
      const reference = text.editingLayout("alpha beta", style, 400);
      try {
        expect(rich.caret(2)).toEqual(reference.caret(0, 1));
        expect(rich.caret(10)).toEqual(reference.caret(6, 1));
        const first = reference.caret(0);
        expect(rich.hit(first.left, first.top + first.height / 2)).toBe(2);
        expect(rich.ranges(2, 14)).toEqual(reference.ranges(0, 10));
      } finally {
        rich.dispose();
        reference.dispose();
      }
      const controller = new AbortController();
      const reason = { cancelled: "rich owner retired" };
      const pending = SkiaRichParagraph.prepare(
        text,
        "pending ".repeat(20000),
        style,
        400,
        owner.kit.BLACK,
        [],
        null,
        controller.signal,
      );
      controller.abort(reason);
      expect(await pending.catch((error: unknown) => error)).toBe(reason);
      expect(text.resourceCount).toBe(0);
      const late = new AbortController();
      const completing = {
        editingLayoutAsync: async (...args: Parameters<typeof text.editingLayoutAsync>) => {
          const shape = await text.editingLayoutAsync(...args);
          late.abort(reason);
          return shape;
        },
      };
      const rejected = SkiaRichParagraph.prepare(
        completing,
        "completed shape",
        style,
        400,
        owner.kit.BLACK,
        [],
        null,
        late.signal,
      );
      expect(await rejected.catch((error: unknown) => error)).toBe(reason);
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest("native bidi caret affinity selects the requested run edge", () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:409: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
  const text = new SkiaParagraphText(owner.kit, fonts);
  const source = "abc אבג xyz\nnext";
  const shape = text.editingLayout(source, { family: "ui", size: 16 }, 400, owner.kit.BLACK);
  try {
    const latin = shape.ranges(3, 4)[0];
    const hebrew = shape.ranges(4, 5)[0];
    expect(latin.dir.value).toBe(1);
    expect(hebrew.dir.value).toBe(0);
    expect(shape.caret(4, -1).left).toBe(latin.left + latin.width);
    expect(shape.caret(4, 1).left).toBe(hebrew.left + hebrew.width);
    expect(shape.caret(4, -1).left).toBeLessThan(shape.caret(4, 1).left);
    const lastHebrew = shape.ranges(6, 7)[0];
    const following = shape.ranges(7, 8)[0];
    expect(shape.caret(7, -1).left).toBe(lastHebrew.left);
    expect(shape.caret(7, 1).left).toBe(following.left);
    expect(shape.caret(7, -1).left).toBeLessThan(shape.caret(7, 1).left);
    expect(shape.caret(12, -1)).toEqual(shape.caret(12, 1));
    expect(shape.caret(0, -1)).toEqual(shape.caret(0, 1));
  } finally {
    shape.dispose();
    text.dispose();
    fonts.dispose();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "async paragraph jobs preserve shaping and isolate mutable font registries",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:441: expected library"),
      undefined,
      { systemFontFallback: true },
    );
    const kit = owner.kit;
    const fonts = kit.TypefaceFontProvider.Make();
    fonts.registerFont(face, "job");
    const style = new kit.ParagraphStyle({
      textStyle: { fontFamilies: ["late", "job"], fontSize: 14, color: kit.BLACK },
    });
    const make = (async: boolean) => {
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(style, fonts);
      if (async)
        requiredFixtureProperty(
          builder,
          "prepareAsync",
          "Missing test capability: prepareAsync",
        ).prepareAsync();
      builder.addText("alpha café e\u0301 😀 אבג\n");
      builder.pushStyle(
        new kit.TextStyle({ fontFamilies: ["job"], fontSize: 20, color: kit.BLACK }),
      );
      builder.addText("styled tail");
      builder.pop();
      return builder;
    };
    try {
      const baselineBuilder = make(false);
      const baseline = baselineBuilder.build();
      baselineBuilder.delete();
      baseline.layout(1000);
      const builder = make(true);
      fonts.registerFont(
        new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)))
          .buffer,
        "late",
      );
      const pending = requiredFixtureProperty(
        builder,
        "buildAsync",
        "Missing test capability: buildAsync",
      ).buildAsync({ width: 1000, mode: "fixed" });
      expect(() => {
        builder.addText("late mutation");
      }).toThrow("transferred");
      builder.delete();
      // A fresh collection must see the newly registered family; the original
      // synchronous collection may retain its prior family-resolution cache.
      const changedBuilder = make(true);
      const changedPending = requiredFixtureProperty(
        changedBuilder,
        "buildAsync",
        "Missing test capability: buildAsync",
      ).buildAsync({ width: 1000, mode: "fixed" });
      changedBuilder.delete();
      const [result, changed] = await Promise.all([pending, changedPending]);
      try {
        expect(result.getLineMetrics()).toEqual(baseline.getLineMetrics());
        expect(result.getLineMetrics()).not.toEqual(changed.getLineMetrics());
        expect(result.getHeight()).toBe(baseline.getHeight());
        expect(result.getLongestLine()).toBe(baseline.getLongestLine());
        expect(result.unresolvedCodepoints()).toEqual([]);
        expect(
          result.getRectsForRange(0, 8, kit.RectHeightStyle.Max, kit.RectWidthStyle.Tight),
        ).toEqual(
          baseline.getRectsForRange(0, 8, kit.RectHeightStyle.Max, kit.RectWidthStyle.Tight),
        );
        const pixels = (paragraph: typeof result) => {
          const surface = requireFixture(
            kit.MakeSurface(400, 80),
            "paragraph-jobs.test.ts:491: expected kit.MakeSurface(400, 80)",
          );
          try {
            surface.getCanvas().clear(kit.WHITE);
            surface.getCanvas().drawParagraph(paragraph, 0, 0);
            return surface.getCanvas().readPixels(0, 0, {
              width: 400,
              height: 80,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            });
          } finally {
            surface.dispose();
          }
        };
        const expectedPixels = pixels(baseline);
        expect(expectedPixels).not.toBeNull();
        expect(pixels(result)).toEqual(expectedPixels);
      } finally {
        result.delete();
        baseline.delete();
        changed.delete();
      }
      fonts.delete();
      expect(owner.resources).toBe(0);
    } finally {
      owner.dispose();
    }
  },
);

nativeTest("long paragraph jobs yield the main thread and require awaited retirement", async () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:523: expected library"),
  );
  const kit = owner.kit;
  const fonts = kit.TypefaceFontProvider.Make();
  fonts.registerFont(face, "job");
  const builder = kit.ParagraphBuilder.MakeFromFontProvider(
    new kit.ParagraphStyle({ textStyle: { fontFamilies: ["job"], fontSize: 14 } }),
    fonts,
  );
  requiredFixtureProperty(
    builder,
    "prepareAsync",
    "Missing test capability: prepareAsync",
  ).prepareAsync();
  builder.addText("long paragraph ".repeat(70000));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  try {
    const start = performance.now();
    const pending = requiredFixtureProperty(
      builder,
      "buildAsync",
      "Missing test capability: buildAsync",
    ).buildAsync({ width: 640, mode: "fixed" });
    const dispatchMs = performance.now() - start;
    let early: unknown;
    try {
      owner.dispose();
    } catch (error) {
      early = error;
    }
    const result = await pending;
    try {
      expect(dispatchMs).toBeLessThan(50);
      expect(ticks).toBeGreaterThan(0);
      expect(early).toBeInstanceOf(AggregateError);
      expect(
        (early as AggregateError).errors.some((error: Error) =>
          error.message.includes("awaited before release"),
        ),
      ).toBe(true);
      expect(result.getNumberOfLines()).toBeGreaterThan(1000);
      expect(result.getHeight()).toBeGreaterThan(10000);
    } finally {
      result.delete();
    }
  } finally {
    clearInterval(timer);
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "async paragraph width policies preserve intrinsic layout and reject invalid dispatch before transfer",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:570: expected library"),
    );
    const kit = owner.kit;
    const fonts = kit.TypefaceFontProvider.Make();
    fonts.registerFont(face, "job");
    const style = new kit.ParagraphStyle({
      applyRoundingHack: false,
      textStyle: { fontFamilies: ["job"], fontSize: 14 },
    });
    try {
      for (const mode of ["intrinsic", "at-least"] as const) {
        const builder = kit.ParagraphBuilder.MakeFromFontProvider(style, fonts);
        {
          expect(
            requiredFixtureProperty(
              builder,
              "buildAsync",
              "Missing test capability: buildAsync",
            ).buildAsync({ width: 10, mode }),
          ).rejects.toThrow("isolated font state");
          await Promise.resolve();
        }
        requiredFixtureProperty(
          builder,
          "prepareAsync",
          "Missing test capability: prepareAsync",
        ).prepareAsync();
        builder.addText("words that exceed the narrow constraint");
        {
          expect(
            requiredFixtureProperty(
              builder,
              "buildAsync",
              "Missing test capability: buildAsync",
            ).buildAsync({ width: -1, mode }),
          ).rejects.toThrow("invalid paragraph job layout");
          await Promise.resolve();
        }
        expect(() => {
          requiredFixtureProperty(
            builder,
            "prepareAsync",
            "Missing test capability: prepareAsync",
          ).prepareAsync();
        }).toThrow("precede builder commands");
        const pending = requiredFixtureProperty(
          builder,
          "buildAsync",
          "Missing test capability: buildAsync",
        ).buildAsync({ width: 10, mode });
        builder.delete();
        const paragraph = await pending;
        try {
          expect(paragraph.getNumberOfLines()).toBe(1);
          expect(paragraph.getLongestLine()).toBeGreaterThan(10);
          expect(paragraph.getLongestLine()).toBeCloseTo(paragraph.getMaxIntrinsicWidth(), 5);
        } finally {
          paragraph.delete();
        }
      }
      fonts.delete();
      expect(owner.resources).toBe(0);
    } finally {
      owner.dispose();
    }
  },
);

nativeTest("layout admission shares native job capacity across owners", async () => {
  const owners = [
    createNativeSkia(requireFixture(library, "paragraph-jobs.test.ts:610: expected library")),
    createNativeSkia(requireFixture(library, "paragraph-jobs.test.ts:610: expected library")),
  ];
  const providers = owners.map(({ kit }) => {
    const fonts = kit.TypefaceFontProvider.Make();
    fonts.registerFont(face, "job");
    return fonts;
  });
  let active = 0;
  let maximum = 0;
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) => {
        const ownerIndex = index % owners.length;
        const owner = requireFixture(
          owners[ownerIndex],
          `Missing native owner at index ${String(ownerIndex)}`,
        );
        const { kit } = owner;
        const provider = requireFixture(
          providers[ownerIndex],
          `Missing font provider at index ${String(ownerIndex)}`,
        );
        return requiredFixtureProperty(
          kit.ParagraphBuilder,
          "runAsync",
          "Missing test capability: runAsync",
        ).runAsync(async () => {
          active++;
          maximum = Math.max(maximum, active);
          const builder = kit.ParagraphBuilder.MakeFromFontProvider(
            new kit.ParagraphStyle({
              textStyle: { fontFamilies: ["job"], fontSize: 14, color: kit.BLACK },
              applyRoundingHack: false,
            }),
            provider,
          );
          try {
            requiredFixtureProperty(
              builder,
              "prepareAsync",
              "Missing test capability: prepareAsync",
            ).prepareAsync();
            builder.addText(`Job ${String(index)}: café e\u0301 😀 `.repeat(100));
            const paragraph = await requiredFixtureProperty(
              builder,
              "buildAsync",
              "Missing test capability: buildAsync",
            ).buildAsync({ width: 400, mode: "fixed" });
            try {
              expect(paragraph.getHeight()).toBeGreaterThan(14);
            } finally {
              paragraph.delete();
            }
          } finally {
            builder.delete();
            active--;
          }
        });
      }),
    );
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(maximum).toBe(4);
    expect(active).toBe(0);
    providers.forEach((fonts) => {
      fonts.delete();
    });
    owners.forEach((owner) => {
      expect(owner.resources).toBe(0);
    });
  } finally {
    owners.forEach((owner) => {
      owner.dispose();
    });
  }
});

nativeTest("shared async editing geometry matches native synchronous shaping", async () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:660: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
  const text = new SkiaParagraphText(owner.kit, fonts);
  try {
    for (const value of ["", "alpha café e\u0301 😀 אבג\nsecond line\n"]) {
      for (const nowrap of [true, false]) {
        for (const align of ["left", "center", "right"] as const) {
          for (const width of [0, 90, 400]) {
            const style = { family: "ui", size: 16, lineHeight: 1.3, nowrap, align } as const;
            const styled = {
              state: {
                text: value + "\u200b",
                links: [],
                ranges: value
                  ? [{ start: 0, end: 5, format: { weight: "bold" as const, italic: true } }]
                  : [],
              },
            };
            const sync = text.editingLayout(value, style, width, owner.kit.BLACK, styled);
            const async = await text.editingLayoutAsync({
              value: value,
              style: style,
              width: width,
              color: owner.kit.BLACK,
              styled: styled,
            });
            try {
              expect(async.width).toBe(sync.width);
              expect(async.height).toBe(sync.height);
              expect(async.getLineMetrics()).toEqual(sync.getLineMetrics());
              expect(async.ranges(0, value.length)).toEqual(sync.ranges(0, value.length));
              for (const offset of [0, Math.floor(value.length / 2), value.length])
                expect(async.caret(offset)).toEqual(sync.caret(offset));
              expect(async.hit(20, 10)).toBe(sync.hit(20, 10));
              expect(async.hitRange(20, 10)).toEqual(sync.hitRange(20, 10));
            } finally {
              async.dispose();
              sync.dispose();
            }
          }
        }
      }
    }
    const controller = new AbortController();
    const reason = { superseded: true };
    const pending = text.editingLayoutAsync({
      value: "cancel ".repeat(10000),
      style: { family: "ui", size: 16 },
      width: 400,
      color: undefined,
      styled: null,
      paint: null,
      signal: controller.signal,
    });
    controller.abort(reason);
    expect(await pending.catch((error: unknown) => error)).toBe(reason);
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "native editor cache retires superseded background layouts before host release",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:728: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const blocks = new SkiaEditorParagraphs();
    const style = { family: "ui", size: 16, lineHeight: 1.3, nowrap: true } as const;
    const create = (value: string) => text.editingLayout(value, style, 400);
    const background = (value: string, _ranges: readonly unknown[], signal: AbortSignal) =>
      text.editingLayoutAsync({
        value: value,
        style: style,
        width: 400,
        color: undefined,
        styled: null,
        paint: null,
        signal: signal,
      });
    try {
      blocks.update("previous ".repeat(20000), [], "same style", create, true, true, background);
      const obsolete = blocks.prepareAsync(0, 400, [0]);
      blocks.update("current document", [], "same style", create, true, true, background);
      const current = blocks.prepareAsync(0, 400, [3]);
      expect(await obsolete).toBeNull();
      expect(await current).toBe(0);
      const baseline = create("current document");
      try {
        expect(blocks.caret(3)).toEqual(baseline.caret(3));
        expect(blocks.width).toBe(baseline.width);
      } finally {
        baseline.dispose();
      }
      blocks.dispose();
      await blocks.settled();
      expect(text.resourceCount).toBe(0);
    } finally {
      blocks.dispose();
      await blocks.settled();
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest("text service requires awaited layouts before releasing shared fonts", async () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:765: expected library"),
  );
  const text = new SkiaText(owner.kit, { ui: face });
  try {
    expect(text.asyncEditingLayout).toBe(true);
    const pending = text.editingLayoutAsync({
      value: "pending ".repeat(20000),
      style: { family: "ui", size: 16 },
      width: 400,
    });
    expect(() => {
      text.dispose();
    }).toThrow("must be awaited");
    const result = await pending;
    await text.layoutsSettled();
    result.dispose();
    expect(text.resourceCount).toBe(1);
    text.dispose();
    expect(text.resourceCount).toBe(0);
    {
      expect(
        text.editingLayoutAsync({ value: "late", style: { family: "ui", size: 16 }, width: 400 }),
      ).rejects.toThrow("disposed");
      await Promise.resolve();
    }
  } finally {
    await text.layoutsSettled();
    text.dispose();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "named system font admission does not change already prepared paragraph jobs",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:795: expected library"),
      undefined,
      { systemFontFallback: true },
    );
    const kit = owner.kit;
    const fonts = kit.TypefaceFontProvider.Make();
    fonts.registerFont(face, "supplied");
    const make = () => {
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(
        new kit.ParagraphStyle({
          textStyle: { fontFamilies: ["document-serif", "supplied"], fontSize: 20 },
        }),
        fonts,
      );
      requiredFixtureProperty(
        builder,
        "prepareAsync",
        "Missing test capability: prepareAsync",
      ).prepareAsync();
      builder.addText("A serif document uses a different family.");
      return builder;
    };
    const before = make();
    const admitted = make();
    try {
      expect(() =>
        requiredFixtureProperty(
          fonts,
          "registerSystemFamily",
          "Missing test capability: registerSystemFamily",
        ).registerSystemFamily("Times New Roman", "supplied"),
      ).toThrow("already registered");
      expect(
        requiredFixtureProperty(
          fonts,
          "registerSystemFamily",
          "Missing test capability: registerSystemFamily",
        ).registerSystemFamily("Times New Roman", "document-serif"),
      ).toBe(true);
      const after = make();
      try {
        const results = await Promise.all(
          [before, admitted, after].map((builder) =>
            requiredFixtureProperty(
              builder,
              "buildAsync",
              "Missing test capability: buildAsync",
            ).buildAsync({ width: 1000, mode: "fixed" }),
          ),
        );
        try {
          expect(results[0].getLineMetrics()).toEqual(results[1].getLineMetrics());
          expect(results[2].getLongestLine()).not.toBe(results[0].getLongestLine());
        } finally {
          for (const result of results) result.delete();
        }
      } finally {
        after.delete();
      }
    } finally {
      before.delete();
      admitted.delete();
      fonts.delete();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest("native rich paragraphs shape resolved base and mixed family stacks", async () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:844: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
  const text = new SkiaParagraphText(owner.kit, fonts);
  try {
    const serif = requireFixture(
      fonts.resolveSystemFamily("Times New Roman"),
      'paragraph-jobs.test.ts:848: expected fonts.resolveSystemFamily("Times New Roman")',
    );
    const sans = requireFixture(
      fonts.resolveSystemFamily("Arial"),
      'paragraph-jobs.test.ts:849: expected fonts.resolveSystemFamily("Arial")',
    );
    expect(serif).toHaveLength(1);
    expect(sans).toHaveLength(1);
    expect(fonts.resolveSystemFamily("Times New Roman")).toBe(serif);
    expect(fonts.resolveSystemFamily("Yore Missing Font 73c34fa6")).toBeNull();
    const count = fonts.provider.countFamilies();
    expect(fonts.resolveSystemFamily("Yore Missing Font 73c34fa6")).toBeNull();
    expect(fonts.provider.countFamilies()).toBe(count);
    const authored = resolveRichFontStack(
      parseRichFontFamilies('"Yore Missing Font 73c34fa6", "Times New Roman", serif'),
      {
        named: (name) => fonts.resolveSystemFamily(name),
        generic: (name) => {
          if (name !== "serif") throw new Error("Unsupported fixture generic");
          return serif;
        },
        fallback: serif,
      },
    );
    expect(authored.missing).toEqual(["Yore Missing Font 73c34fa6"]);
    expect(authored.aliases).toEqual(serif);
    const base = [...authored.aliases],
      run = [...sans];
    const source = "Serif  and sans";
    const pending = SkiaRichParagraph.prepare(
      text,
      source,
      { size: 20, fontFamilies: base },
      800,
      owner.kit.BLACK,
      [{ start: 11, end: source.length, format: { fontFamilies: run, weight: "bold" } }],
      null,
      new AbortController().signal,
    );
    base[0] = "invalid late mutation";
    run[0] = "invalid late mutation";
    const rich = await pending;
    const reference = text.editingLayout(
      "Serif and sans",
      { size: 20, fontFamilies: serif },
      800,
      owner.kit.BLACK,
      {
        state: {
          text: "Serif and sans\u200b",
          links: [],
          ranges: [{ start: 10, end: 14, format: { fontFamilies: sans, weight: "bold" } }],
        },
      },
    );
    const uniform = text.editingLayout("Serif and sans", { size: 20, fontFamilies: serif }, 800);
    try {
      expect(rich.width).toBe(reference.width);
      expect(rich.width).not.toBe(uniform.width);
      expect(rich.height).toBe(reference.height);
      expect(rich.caret(11)).toEqual(reference.caret(10, 1));
      expect(rich.caret(source.length)).toEqual(reference.caret(14, 1));
    } finally {
      rich.dispose();
      reference.dispose();
      uniform.dispose();
    }
    expect(text.resourceCount).toBe(0);
  } finally {
    text.dispose();
    fonts.dispose();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

for (const direction of ["ltr", "rtl"] as const)
  nativeTest(
    `native rich ${direction} heading typography shapes inherited profile values`,
    async () => {
      const owner = createNativeSkia(
        requireFixture(library, "paragraph-jobs.test.ts:924: expected library"),
        undefined,
        { systemFontFallback: true },
      );
      const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
      const text = new SkiaParagraphText(owner.kit, fonts);
      try {
        const families = parseRichFontFamilies('"Times New Roman",serif');
        const flow = richStyleFlow(
          parseRichHtml(
            `<h1 dir="${direction}">Heading <small style="font-family:Arial;font-style:oblique;color:rgb(18 160 221 / .5)">words</small> wrap</h1>`,
            wordProcessorPolicy(() => false),
          ).root,
          {
            families,
            size: 14,
            lineHeight: 1.5,
            weight: 400,
            style: "normal",
            paragraph: { alignment: "start", direction: "ltr" },
            foreground: { rgb: [0, 0, 0], opacity: 1 },
          },
          {
            foreground: () => ({
              initial: { rgb: [0, 0, 0], opacity: 1 },
              link: { rgb: [0, 0, 238], opacity: 1 },
              mark: { rgb: [0, 0, 0], opacity: 1 },
              css: richCssColor,
            }),
            initialFamilies: parseRichFontFamilies("Times"),
            monoFamilies: parseRichFontFamilies("monospace"),
            metrics: () => ({
              rootSize: 16,
              absoluteSizes: {
                "xx-small": 9,
                "x-small": 10,
                small: 13,
                medium: 16,
                large: 18,
                "x-large": 24,
                "xx-large": 32,
                "xxx-large": 48,
              },
            }),
          },
          () => false,
        );
        if (flow.kind !== "block") throw new Error("Expected heading block");
        const heading = requireFixture(flow.children[0], "Expected heading child");
        if (heading.kind !== "block") throw new Error("Expected nested heading block");
        const headingParagraph = requireFixture(heading.children[0], "Expected heading paragraph");
        if (headingParagraph.kind !== "paragraph") throw new Error("Expected heading paragraph");
        const paragraph = headingParagraph;
        const compiled = paragraph.computed;
        const serif = requireFixture(
          fonts.resolveSystemFamily("Times New Roman"),
          'paragraph-jobs.test.ts:976: expected fonts.resolveSystemFamily("Times New Roman")',
        );
        expect(compiled.style).toBe("normal");
        const paint: StyledParagraphPaint = {
          color(value) {
            if (!("rgb" in value)) throw new Error("Expected resolved fixture RGB");
            return owner.kit.Color4f(
              value.rgb[0] / 255,
              value.rgb[1] / 255,
              value.rgb[2] / 255,
              value.opacity,
            );
          },
          icon() {
            throw new Error("No icons in this fixture");
          },
        };
        const rich = await SkiaRichDocument.prepareTree(text, flow, {
          width: 150,
          paint,
          signal: new AbortController().signal,
          fonts: {
            named: (name) => fonts.resolveSystemFamily(name),
            generic: () => serif,
            fallback: serif,
          },
          isEmbed: () => false,
          place: () => ({ gapBefore: 0, insetLeft: 0, insetRight: 0, whitespace: "normal" }),
        });
        expect(rich.missingFamilies).toEqual([]);
        const reference = text.editingLayout(
          "Heading words wrap",
          {
            size: 25.2,
            lineHeight: 1.5,
            weight: 700,
            fontFamilies: serif,
            direction,
            align: direction === "rtl" ? "right" : "left",
          },
          150,
          owner.kit.BLACK,
          {
            state: {
              text: "Heading words wrap\u200b",
              links: [],
              ranges: [
                {
                  start: 8,
                  end: 13,
                  format: {
                    scale: 1 / 1.2,
                    weight: 700,
                    fontStyle: "oblique",
                    fontFamilies: [
                      ...requireFixture(
                        fonts.resolveSystemFamily("Arial"),
                        'paragraph-jobs.test.ts:1029: expected fonts.resolveSystemFamily("Arial")',
                      ),
                      ...serif,
                    ],
                    foreground: { rgb: [18, 160, 221], opacity: 0.5 },
                  },
                },
              ],
            },
          },
          paint,
        );
        try {
          const pixels = (shape: {
            draw(canvas: Parameters<typeof rich.draw>[0], x: number, y: number): void;
          }) => {
            const surface = requireFixture(
              owner.kit.MakeSurface(180, 120),
              "paragraph-jobs.test.ts:1042: expected owner.kit.MakeSurface(180, 120)",
            );
            try {
              surface.getCanvas().clear(owner.kit.WHITE);
              shape.draw(surface.getCanvas(), 0, 0);
              return surface.getCanvas().readPixels(0, 0, {
                width: 180,
                height: 120,
                colorType: owner.kit.ColorType.RGBA_8888,
                alphaType: owner.kit.AlphaType.Unpremul,
                colorSpace: owner.kit.ColorSpace.SRGB,
              });
            } finally {
              surface.dispose();
            }
          };
          const expected = pixels(reference);
          expect(expected).not.toBeNull();
          expect(
            pixels({
              draw: (canvas, x, y) => {
                rich.draw(canvas, x, y, { top: 0, bottom: rich.height });
              },
            }),
          ).toEqual(expected);
          expect(
            Array.from(
              requireFixture(expected, "paragraph-jobs.test.ts:1064: expected expected"),
            ).some((channel) => channel !== 255),
          ).toBe(true);
          expect(rich.width).toBe(Math.max(150, reference.width));
          expect(rich.height).toBe(reference.height);
          for (const offset of [0, 7, 14, 18]) {
            const { left, top, width, height } = rich.treeCaret(paragraph.source.point(offset));
            expect({ left, top, width, height }).toEqual(reference.caret(offset, 1));
          }
        } finally {
          rich.dispose();
          reference.dispose();
        }
        expect(text.resourceCount).toBe(0);
      } finally {
        text.dispose();
        fonts.dispose();
        owner.dispose();
      }
      expect(owner.resources).toBe(0);
    },
  );

nativeTest(
  "native rich inline line heights preserve fixed lengths and queued ownership",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:1088: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const shape = (
      lineHeight: number | { unit: "px"; value: number },
      parentHeight: number | "normal" = 1.2,
    ) =>
      text.editingLayoutAsync({
        value: "word",
        style: { family: "ui", size: 20, lineHeight: parentHeight },
        width: 500,
        color: owner.kit.BLACK,
        styled: {
          state: {
            text: "word\u200b",
            links: [],
            ranges: [{ start: 0, end: 4, format: { scale: 2, lineHeight } }],
          },
        },
      });
    try {
      const height = { unit: "px" as const, value: 80 };
      const pending = shape(height);
      height.value = 200;
      const fixed = await pending,
        multiplied = await shape(4);
      try {
        expect(fixed.height).toBeCloseTo(80, 4);
        expect(multiplied.height).toBeCloseTo(160, 4);
        expect(fixed.width).toBe(multiplied.width);
        expect(fixed.caret(0, 1).height).toBeLessThan(multiplied.caret(0, 1).height);
      } finally {
        fixed.dispose();
        multiplied.dispose();
      }
      const zero = await shape(0);
      try {
        expect(zero.height).toBe(24);
      } finally {
        zero.dispose();
      }
      for (const parent of [1.2, "normal"] as const) {
        const fractional = await shape({ unit: "px", value: 80.5 }, parent);
        try {
          expect(fractional.height).toBe(80.5);
        } finally {
          fractional.dispose();
        }
      }
      {
        expect(shape({ unit: "px", value: -1 })).rejects.toThrow("run line height");
        await Promise.resolve();
      }
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

// Expected heights measured in Chromium with the same bundled physical font.
// Exercises the CSS-metrics source patch directly before shared rich admission.
nativeTest("CSS metrics preserve natural struts, fractional runs and run-order identity", () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:1151: expected library"),
  );
  const kit = owner.kit;
  const fonts = kit.TypefaceFontProvider.Make();
  fonts.registerFont(
    new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ),
    "probe",
  );
  try {
    for (const normalParent of [false, true]) {
      const cases: readonly [readonly (number | null)[], number][] = [
        [[0], normalParent ? 25 : 24],
        [[80], 80],
        [[80.5], 80.5],
        [[160], 160],
        [[40, null], 50],
        [[null, 40], 50],
        [[0, null], 50],
        [[null, 0], 50],
      ];
      for (const [heights, expected] of cases) {
        const builder = kit.ParagraphBuilder.MakeFromFontProvider(
          new kit.ParagraphStyle({
            applyRoundingHack: false,
            disableHinting: true,
            textStyle: {
              fontFamilies: ["probe"],
              fontSize: 20,
              heightMultiplier: normalParent ? undefined : 1.2,
              halfLeading: true,
            },
            strutStyle: {
              strutEnabled: true,
              forceStrutHeight: false,
              fontFamilies: ["probe"],
              fontSize: 20,
              heightMultiplier: normalParent ? undefined : 1.2,
              cssLineHeight: normalParent ? undefined : 24,
              cssMetrics: true,
            },
          }),
          fonts,
        );
        try {
          for (const height of heights) {
            builder.pushStyle(
              new kit.TextStyle({
                fontFamilies: ["probe"],
                fontSize: 40,
                heightMultiplier: height === null ? undefined : height / 40,
                halfLeading: true,
              }),
            );
            builder.addText("word");
            builder.pop();
          }
          builder.addText("\u200b");
          const paragraph = builder.build();
          try {
            paragraph.layout(500);
            expect(paragraph.getHeight()).toBe(expected);
          } finally {
            paragraph.delete();
          }
        } finally {
          builder.delete();
        }
      }
    }
  } finally {
    fonts.delete();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest("CSS-metric ellipsis retains paragraph context and retires its shaped run", () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:1229: expected library"),
  );
  const kit = owner.kit;
  const fonts = kit.TypefaceFontProvider.Make();
  fonts.registerFont(
    new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ),
    "probe",
  );
  try {
    for (const heightMultiplier of [undefined, 0, 1.2]) {
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(
        new kit.ParagraphStyle({
          maxLines: 1,
          ellipsis: "…",
          textStyle: { fontFamilies: ["probe"], fontSize: 20, heightMultiplier, halfLeading: true },
          strutStyle: {
            strutEnabled: true,
            fontFamilies: ["probe"],
            fontSize: 20,
            cssMetrics: true,
          },
        }),
        fonts,
      );
      try {
        builder.addText("a long line that must truncate");
        const paragraph = builder.build();
        try {
          paragraph.layout(50);
          expect(paragraph.getLineMetrics()).toHaveLength(1);
          expect(paragraph.getHeight()).toBe(25);
        } finally {
          paragraph.delete();
        }
      } finally {
        builder.delete();
      }
    }
  } finally {
    fonts.delete();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest("CSS metrics preserve authored placeholder dimensions without font rounding", () => {
  const owner = createNativeSkia(
    requireFixture(library, "paragraph-jobs.test.ts:1276: expected library"),
  );
  const kit = owner.kit;
  const fonts = kit.TypefaceFontProvider.Make();
  fonts.registerFont(face, "probe");
  try {
    for (const size of [20, 20.5, 8.25]) {
      const builder = kit.ParagraphBuilder.MakeFromFontProvider(
        new kit.ParagraphStyle({
          textStyle: { fontFamilies: ["probe"], fontSize: 20 },
          strutStyle: {
            strutEnabled: true,
            fontFamilies: ["probe"],
            fontSize: 20,
            cssMetrics: true,
          },
        }),
        fonts,
      );
      try {
        builder.addPlaceholder(
          size,
          size,
          kit.PlaceholderAlignment.Baseline,
          kit.TextBaseline.Alphabetic,
          size * 0.875,
        );
        builder.addText(" x");
        const paragraph = builder.build();
        try {
          paragraph.layout(200);
          const boxes = paragraph.getRectsForPlaceholders();
          expect(boxes).toHaveLength(1);
          const [left, top, right, bottom] = boxes[0].rect;
          // Edges are float32 SkScalars. Bound subtraction error by their
          // representable precision; a pixel of box growth still fails.
          for (const [start, end] of [
            [left, right],
            [top, bottom],
          ]) {
            const error = (Math.abs(start) + Math.abs(end) + size) * 2 ** -23;
            expect(Math.abs(end - start - size)).toBeLessThanOrEqual(error);
          }
        } finally {
          paragraph.delete();
        }
      } finally {
        builder.delete();
      }
    }
  } finally {
    fonts.delete();
    owner.dispose();
  }
  expect(owner.resources).toBe(0);
});

nativeTest(
  "queued rich paragraph shaping captures base direction before caller mutation",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:1335: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const style = {
      family: "ui" as const,
      size: 20,
      lineHeight: 1.4,
      direction: "rtl" as "rtl" | "ltr",
    };
    try {
      const pending = text.editingLayoutAsync({ value: "abc 123!", style: style, width: 400 });
      style.direction = "ltr";
      const rtl = await pending;
      const ltr = text.editingLayout("abc 123!", style, 400);
      try {
        expect(rtl.ranges(7, 8)[0].dir.value).toBe(0);
        expect(ltr.ranges(7, 8)[0].dir.value).toBe(1);
        expect(rtl.caret(0, 1).left).toBeGreaterThan(ltr.caret(0, 1).left);
      } finally {
        rtl.dispose();
        ltr.dispose();
      }
      Object.assign(style, { direction: "auto" });
      expect(() => text.editingLayout("unresolved", style, 400)).toThrow("base direction");
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
    }
    expect(owner.resources).toBe(0);
  },
);

nativeTest(
  "rich document tree geometry preserves empty blocks and selection direction",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "paragraph-jobs.test.ts:1372: expected library"),
    );
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const host = text;
    const color = owner.kit.BLACK;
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
      let layout!: SkiaRichDocument;
      const projection = new SkiaRichPresentation(async (_value, signal) => {
        layout = await SkiaRichDocument.prepare(host, plans, 200, null, signal, source);
        return layout;
      });
      const empty = { path: [1, 0], offset: 0 };
      const install = await projection.prepare(
        { root, revision: 1, selection: { anchor: empty, focus: empty } },
        new AbortController().signal,
      );
      try {
        expect(projection.view).toBeNull();
        install();
        expect(projection.view?.revision).toBe(1);
        expect(projection.view?.layout).toBe(layout);
        const box = layout.treeCaret(empty);
        expect(layout.treeHit(box.left, box.top + box.height / 2)).toEqual(empty);
        const anchor = { path: [0, 0], offset: 2 },
          focus = { path: [1, 1, 0], offset: 2 };
        const down = layout.treeVertical(anchor, 1);
        expect(down.point).toEqual(empty);
        expect(down.x).toBe(layout.treeCaret(anchor).left);
        const next = layout.treeVertical(down.point, 1, down.x);
        expect(next.point).toEqual(focus);
        expect(next.x).toBe(down.x);
        const up = layout.treeVertical(next.point, -1, next.x);
        expect(up.point).toEqual(empty);
        expect(layout.treeVertical(up.point, -1, up.x).point).toEqual(anchor);
        expect(layout.treeVertical(anchor, -1).point).toEqual(anchor);
        expect(layout.treeVertical(focus, 1).point).toEqual(focus);
        expect(() => layout.treeVertical(anchor, 1, NaN)).toThrow("Invalid rich vertical");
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
        const disposal = projection.dispose();
        expect(projection.dispose()).toBe(disposal);
        await disposal;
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
        await projection.dispose();
      }
      expect(text.resourceCount).toBe(0);
    } finally {
      text.dispose();
      fonts.dispose();
      owner.dispose();
      expect(owner.resources).toBe(0);
    }
  },
);
