import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { parseRichHtml } from "../../../gui/internal/rich-text/html.ts";
import { wordProcessorPolicy } from "../../renderer/rich-text-policy.ts";
import { prepareSkiaRichProfile } from "../../renderer/skia-rich-profile.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import type { ThemeColor } from "../../renderer/types.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest("native profile headings follow Page's measured margins and collapsing", async () => {
  const native = createNativeSkia(library!, undefined, { systemFontFallback: true });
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
      tops.forEach((top, index) => expect(Math.abs(top - chromium[index])).toBeLessThan(0.1));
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
      tops.forEach((top, index) => expect(Math.abs(top - chromium[index])).toBeLessThan(0.1));
    } finally {
      two.dispose();
    }
    await expect(prepare("<blockquote>Quoted</blockquote>")).rejects.toThrow(
      "not implemented for BLOCKQUOTE",
    );
  } finally {
    await text.layoutsSettled();
    text.dispose();
    expect(native.resources).toBe(0);
    native.dispose();
  }
});
