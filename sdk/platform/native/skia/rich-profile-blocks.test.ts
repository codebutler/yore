import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { parseRichHtml } from "../../renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../renderer/rich-text-policy.ts";
import { prepareSkiaRichProfile } from "../../renderer/skia-rich-profile.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import type { ThemeColor } from "../../renderer/types.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest("native profile headings follow Page's measured margins and collapsing", async () => {
  const native = createNativeSkia(
    requireFixture(library, "rich-profile-blocks.test.ts:15: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(native.kit, singleFaceFontAssets({ ui: face }));
  const colors: ThemeColor[] = [];
  const paint = {
    color: (value: ThemeColor) => {
      colors.push(value);
      return native.kit.BLACK;
    },
    icon: () => {
      throw new Error("Unexpected profile icon");
    },
  };
  const prepare = (html: string) =>
    prepareSkiaRichProfile(
      text,
      parseRichHtml(
        html,
        wordProcessorPolicy(() => false),
      ).root,
      200,
      paint,
      new AbortController().signal,
    );
  try {
    // Chromium, Page at a 200px content width (docs/repros/rich-block-margins.mjs):
    // tops on its 1/64px layout grid, heights 21 / 37.8 / 21 / 0 / 21 / 25.2 / 37.8.
    const layout = await prepare(
      "<p>a</p><h1>Head</h1><p>b</p><h1></h1><p>c</p><h3>Three</h3><h1>End</h1>",
    );
    try {
      const tops = [0, 1, 2, 3, 4, 5, 6].map(
        (block) => layout.treeCaret({ path: block === 3 ? [3] : [block, 0], offset: 0 }).top,
      );
      const chromium = [16, 49.59375, 94.9375, 128.53125, 128.53125, 157.921875, 195.703125];
      tops.forEach((top, index) => {
        expect(Math.abs(top - chromium[index])).toBeLessThan(0.1);
      });
      // The last H1's bottom margin stays inside the root padding.
      // Chromium: 195.703125 + 37.796875 + 7.56 + 16.
      expect(Math.abs(layout.height - (233.5 + 7.56 + 16))).toBeLessThan(0.1);
    } finally {
      layout.dispose();
    }
    // A heading inside a division collapses its margins through the division.
    const nested = await prepare("<p>a</p><div><h1>In div</h1></div><p>z</p>");
    try {
      expect(nested.treeCaret({ path: [1, 0, 0], offset: 0 }).top).toBeCloseTo(16 + 21 + 12.6, 1);
      expect(nested.treeCaret({ path: [2, 0], offset: 0 }).top).toBeCloseTo(
        16 + 21 + 12.6 + 37.8 + 7.56,
        1,
      );
    } finally {
      nested.dispose();
    }
    // White space alone makes no line box, so the margins collapse through it.
    const blank = await prepare("<p>a</p><h1> </h1><p>b</p>");
    try {
      expect(blank.treeCaret({ path: [2, 0], offset: 0 }).top).toBeCloseTo(16 + 21 + 12.6, 1);
    } finally {
      blank.dispose();
    }
    // Headings inherit the document foreground in both modes.
    expect(colors.some((color) => "light" in color)).toBe(false);
    // H2 (Chromium: 700 20.3px / 30.45px, margins 10.15px 0 6.09px).
    const two = await prepare("<p>a</p><h2>Two</h2><p>b</p><h1>One</h1><h2>Two</h2><p>z</p>");
    try {
      const tops = [0, 1, 2, 3, 4, 5].map(
        (block) => two.treeCaret({ path: [block, 0], offset: 0 }).top,
      );
      const chromium = [16, 47.140625, 83.65625, 117.25, 165.1875, 201.703125];
      tops.forEach((top, index) => {
        expect(Math.abs(top - chromium[index])).toBeLessThan(0.1);
      });
    } finally {
      two.dispose();
    }
    {
      expect(prepare("<p>some <code>code</code></p>")).rejects.toThrow("not implemented for CODE");
      await Promise.resolve();
    }
  } finally {
    await text.layoutsSettled();
    text.dispose();
    expect(native.resources).toBe(0);
    native.dispose();
  }
});

nativeTest(
  "native profile lays Page's lists, quote, code, rule and marks out where Chromium does",
  async () => {
    const { PAGE_BLOCKS_FIXTURE, PAGE_BLOCKS_PROBES } =
      await import("../../../../docs/repros/page-blocks-fixture.ts");
    const { buildOffsetMap } = await import("../../text-offsets.ts");
    const { richTreePath } = await import("../../renderer/rich-text-selection.ts");
    const native = createNativeSkia(
      requireFixture(library, "rich-profile-blocks.test.ts:108: expected library"),
      undefined,
      { systemFontFallback: true },
    );
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    // Page's code font is Monaspace Krypton, the UI face.
    const text = new SkiaText(native.kit, singleFaceFontAssets({ ui: face, mono: face }));
    const paint = {
      color: () => native.kit.BLACK,
      icon: () => {
        throw new Error("Unexpected profile icon");
      },
    };
    const root = parseRichHtml(
      PAGE_BLOCKS_FIXTURE,
      wordProcessorPolicy(() => false),
    ).root;
    // Chromium 153, browser Page at a 720px editor (docs/repros/page-blocks.mjs):
    // each probe's second character, left edge and vertical centre.
    const chromium: Record<(typeof PAGE_BLOCKS_PROBES)[number], [number, number]> = {
      Blocks: [37.22, 47.09],
      Centered: [329.5, 84.44],
      Right: [649.94, 105.44],
      One: [30.52, 126.44],
      "Nested two": [30.52, 189.44],
      Deep: [30.52, 210.44],
      Second: [28.2, 252.44],
      Inner: [25.08, 273.44],
      "A quoted": [43.72, 305.44],
      code: [39.05, 345.44],
      second: [55.17, 364.94],
      under: [27.41, 413.09],
      "2 x": [109.13, 413.09],
      link: [134.94, 413.09],
      hi: [165.44, 413.09],
      Indented: [65.08, 437.39],
      After: [30.52, 458.39],
    };
    const layout = await prepareSkiaRichProfile(
      text,
      root,
      720,
      paint,
      new AbortController().signal,
    );
    try {
      const map = buildOffsetMap(root);
      const flat = map.text;
      for (const probe of PAGE_BLOCKS_PROBES) {
        const at = map.pointAt(flat.indexOf(probe) + 1, "start");
        const caret = layout.treeCaret({
          path: requireFixture(
            richTreePath(root, at.node as typeof root),
            "rich-profile-blocks.test.ts:158: expected richTreePath(root, at.node as typeof root)",
          ),
          offset: at.offset,
        });
        const [x, y] = chromium[probe];
        // Where Chromium puts it, sub/superscript line included: the shared
        // SkParagraph patch removes the half letter-spacing line shift and
        // counts a baseline shift once (vendor/canvaskit/CSS-LINE-HEIGHT-PATCH.md).
        expect(Math.abs(caret.left - x)).toBeLessThan(0.5);
        expect(Math.abs(caret.top + caret.height / 2 - y)).toBeLessThan(0.5);
      }
    } finally {
      layout.dispose();
      await text.layoutsSettled();
      text.dispose();
      expect(native.resources).toBe(0);
      native.dispose();
    }
  },
);

nativeTest("native profile lays tables out as Chromium's automatic table layout does", async () => {
  const { PAGE_TABLES_FIXTURE, PAGE_TABLES_PROBES } =
    await import("../../../../docs/repros/page-blocks-fixture.ts");
  const { buildOffsetMap } = await import("../../text-offsets.ts");
  const { richTreePath } = await import("../../renderer/rich-text-selection.ts");
  const native = createNativeSkia(
    requireFixture(library, "rich-profile-blocks.test.ts:183: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(native.kit, singleFaceFontAssets({ ui: face, mono: face }));
  const paint = {
    color: () => native.kit.BLACK,
    icon: () => {
      throw new Error("Unexpected profile icon");
    },
  };
  const root = parseRichHtml(
    PAGE_TABLES_FIXTURE,
    wordProcessorPolicy(() => false),
  ).root;
  // Chromium 153, browser Page at a 720px editor (docs/repros/page-blocks.mjs
  // `runTables`): each probe's second character, left edge and centre.
  const chromium: Record<(typeof PAGE_TABLES_PROBES)[number], [number, number]> = {
    Before: [29.75, 26.5],
    Head: [33.3, 49.5],
    Two: [70.09, 49.5],
    "b cell": [64.98, 72.5],
    Short: [30.2, 129],
    "A much": [66.59, 118.5],
    share: [236.5, 139.5],
    "Para one": [664.19, 97.5],
    "Para two": [664.19, 139.5],
    Last: [664.95, 183.5],
    After: [30.52, 206.5],
  };
  const layout = await prepareSkiaRichProfile(text, root, 720, paint, new AbortController().signal);
  try {
    const map = buildOffsetMap(root);
    const point = (offset: number) => {
      const at = map.pointAt(offset, "start");
      return {
        path: requireFixture(
          richTreePath(root, at.node as typeof root),
          "rich-profile-blocks.test.ts:218: expected richTreePath(root, at.node as typeof root)",
        ),
        offset: at.offset,
      };
    };
    for (const probe of PAGE_TABLES_PROBES) {
      const caret = layout.treeCaret(point(map.text.indexOf(probe) + 1));
      const [x, y] = chromium[probe];
      // Every line's vertical place matches. A later column's x is off by the
      // 0.42px of letter spacing each column's measured width carries
      // (docs/native-rich-text-editing.md); lines no longer shift by 0.21px.
      expect(Math.abs(caret.top + caret.height / 2 - y)).toBeLessThan(0.5);
      expect(Math.abs(caret.left - x)).toBeLessThan(0.5);
    }
    // A press in a cell, below its centred text, reaches that cell.
    const short = layout.treeHit(40, 95);
    expect(JSON.stringify(short.path)).toBe(JSON.stringify(point(map.text.indexOf("Short")).path));
    // Between two paragraphs of one cell, the nearer one is reached.
    // ("Para one" wraps: its last line ends at its end.)
    const one = layout.treeCaret(point(map.text.indexOf("Para one") + 8));
    const two = layout.treeCaret(point(map.text.indexOf("Para two") + 1));
    const gap = (one.bottom + two.top) / 2;
    expect(JSON.stringify(layout.treeHit(one.left, gap - 2).path)).toBe(
      JSON.stringify(point(map.text.indexOf("Para one")).path),
    );
    expect(JSON.stringify(layout.treeHit(one.left, gap + 2).path)).toBe(
      JSON.stringify(point(map.text.indexOf("Para two")).path),
    );
    // Down from a header cell goes to the cell beneath it, not the next cell.
    const down = layout.treeVertical(point(map.text.indexOf("Head") + 1), 1);
    expect(JSON.stringify(down.point.path)).toBe(
      JSON.stringify(point(map.text.indexOf("a\n")).path),
    );
    // A pretty-printed table (white space between its parts and its cells)
    // lays out as the compact one does.
    const tidy = "<table><tbody><tr><td>one</td><td>two</td></tr></tbody></table>";
    const pretty =
      "<table>\n  <tbody>\n    <tr>\n      <td>one</td>\n      <td>two</td>\n    </tr>\n  </tbody>\n</table>";
    const place = async (html: string) => {
      const tree = parseRichHtml(
        html,
        wordProcessorPolicy(() => false),
      ).root;
      const offsets = buildOffsetMap(tree);
      const prepared = await prepareSkiaRichProfile(
        text,
        tree,
        720,
        paint,
        new AbortController().signal,
      );
      try {
        const at = offsets.pointAt(offsets.text.indexOf("two"), "start");
        const caret = prepared.treeCaret({
          path: requireFixture(
            richTreePath(tree, at.node as typeof tree),
            "rich-profile-blocks.test.ts:269: expected richTreePath(tree, at.node as typeof tree)",
          ),
          offset: at.offset,
        });
        return [caret.left, caret.top, prepared.height];
      } finally {
        prepared.dispose();
      }
    };
    expect(await place(pretty)).toEqual(await place(tidy));
    // A viewport ending between a centred short cell's top and the wrapped
    // cell's beside it still draws the wrapped one (blocks are in document
    // order, not vertical order).
    const uneven = parseRichHtml(
      "<table><tbody><tr><td>a</td><td>one two three four five six seven eight</td></tr></tbody></table>",
      wordProcessorPolicy(() => false),
    ).root;
    const cells = await prepareSkiaRichProfile(
      text,
      uneven,
      140,
      paint,
      new AbortController().signal,
    );
    try {
      const short = cells.treeCaret({ path: [0, 0, 0, 0, 0], offset: 0 }).top;
      const tall = cells.treeCaret({ path: [0, 0, 0, 1, 0], offset: 0 }).top;
      expect(tall).toBeLessThan(short);
      let drawn = 0;
      const canvas = new Proxy(
        {},
        {
          get: (_target, name) => (name === "drawParagraph" ? () => drawn++ : () => undefined),
        },
      ) as never;
      cells.draw(canvas, 0, 0, { top: 0, bottom: (short + tall) / 2 }, native.kit);
      expect(drawn).toBeGreaterThan(0);
    } finally {
      cells.dispose();
    }
    // A table wider than the editor overflows it (Chromium keeps each column
    // at least its min-content width) instead of refusing the document.
    const wide = parseRichHtml(
      "<table><tbody><tr><td>Supercalifragilistic</td><td>Antidisestablishment</td></tr></tbody></table>",
      wordProcessorPolicy(() => false),
    ).root;
    const overflow = await prepareSkiaRichProfile(
      text,
      wide,
      120,
      paint,
      new AbortController().signal,
    );
    try {
      expect(overflow.width).toBeGreaterThan(120);
    } finally {
      overflow.dispose();
    }
  } finally {
    layout.dispose();
    await text.layoutsSettled();
    text.dispose();
    expect(native.resources).toBe(0);
    native.dispose();
  }
});

nativeTest("native profile places inline and floated objects where Chromium does", async () => {
  const fixtures = await import("../../../../docs/repros/page-blocks-fixture.ts");
  const { buildOffsetMap } = await import("../../text-offsets.ts");
  const { richTreePath } = await import("../../renderer/rich-text-selection.ts");
  const native = createNativeSkia(
    requireFixture(library, "rich-profile-blocks.test.ts:339: expected library"),
    undefined,
    { systemFontFallback: true },
  );
  const face = new Uint8Array(
    readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
  ).buffer;
  const text = new SkiaText(native.kit, singleFaceFontAssets({ ui: face, mono: face }));
  const paint = {
    color: () => native.kit.BLACK,
    icon: () => {
      throw new Error("Unexpected profile icon");
    },
  };
  const documents: { delete(): void }[] = [];
  const objects = {
    svg: (source: string) => {
      const document = text.makeSvg(new TextEncoder().encode(source));
      documents.push(document);
      return document;
    },
    read: (path: string) =>
      fixturePromise(() => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8")),
  };
  const layout = async (html: string) => {
    const root = parseRichHtml(
      html,
      wordProcessorPolicy(() => false),
    ).root;
    const prepared = await prepareSkiaRichProfile(
      text,
      root,
      720,
      paint,
      new AbortController().signal,
      objects,
    );
    const map = buildOffsetMap(root, {
      isEmbed: (node) =>
        (node as { tagName?: string }).tagName === "svg" ||
        (node as { tagName?: string }).tagName === "IMG",
    });
    const probe = (value: string) => {
      const at = map.pointAt(map.text.indexOf(value) + 1, "start");
      const caret = prepared.treeCaret({
        path: requireFixture(
          richTreePath(root, at.node as typeof root),
          "rich-profile-blocks.test.ts:381: expected richTreePath(root, at.node as typeof root)",
        ),
        offset: at.offset,
      });
      return [caret.left, caret.top + caret.height / 2];
    };
    return { prepared, probe };
  };
  try {
    // Chromium 153 (docs/repros/page-blocks.mjs `run` on the objects fixture):
    // FancyText 52.28, 31, 160 × 90; Clipart 251.88, 16, 120 × 120.
    const inline = await layout(fixtures.PAGE_OBJECTS_FIXTURE);
    try {
      const [fancy, clip] = inline.prepared.objects;
      expect(Math.abs(fancy.left - 52.28)).toBeLessThan(0.5);
      expect(Math.abs(fancy.top - 31)).toBeLessThan(0.5);
      expect(Math.abs(clip.left - 251.88)).toBeLessThan(0.7);
      expect(Math.abs(clip.top - 16)).toBeLessThan(0.5);
      expect([Math.round(clip.width), Math.round(clip.height)]).toEqual([120, 120]);
      expect(Math.abs(inline.probe("Next line")[1] - 146.5)).toBeLessThan(0.5);
    } finally {
      inline.prepared.dispose();
    }
    // `runFloats`: the Clipart floated left at 20, 16; the FancyText floated
    // right at 540, 58 (the top of its anchor's line); the probes.
    const chromium: Record<(typeof fixtures.PAGE_FLOATS_PROBES)[number], [number, number]> = {
      "The cat": [160.97, 26.5],
      whole: [390.73, 47.5],
      More: [582.2, 47.5],
      "And the": [476.34, 68.5],
      wrap: [265.69, 68.5],
      alone: [213.38, 131.5],
      "A second": [162.14, 152.5],
      reaches: [458.38, 152.5],
      Last: [28.97, 194.5],
    };
    const floated = await layout(fixtures.PAGE_FLOATS_FIXTURE);
    try {
      const [clip, fancy] = floated.prepared.objects;
      expect([clip.left, clip.top, Math.round(clip.width)]).toEqual([20, 16, 120]);
      expect(Math.abs(fancy.left - 540)).toBeLessThan(0.5);
      expect(Math.abs(fancy.top - 58)).toBeLessThan(0.5);
      for (const probe of fixtures.PAGE_FLOATS_PROBES) {
        const [x, y] = floated.probe(probe);
        expect([probe, Math.abs(y - chromium[probe][1]) < 0.5]).toEqual([probe, true]);
        expect([probe, Math.abs(x - chromium[probe][0]) < 0.5]).toEqual([probe, true]);
      }
    } finally {
      floated.prepared.dispose();
    }
  } finally {
    for (const document of documents) document.delete();
    await text.layoutsSettled();
    text.dispose();
    expect(native.resources).toBe(0);
    native.dispose();
  }
});
