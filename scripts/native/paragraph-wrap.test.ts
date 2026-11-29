import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { NativeFontCollection } from "../../sdk/platform/renderer/native-font-collection.ts";
import { SkiaParagraphText } from "../../sdk/platform/renderer/skia-paragraph.ts";
import { singleFaceFontAssets } from "../../sdk/platform/font-assets.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest(
  "native SkParagraph emergency wrapping retains hit-test offsets and releases resources",
  () => {
    const owner = createNativeSkia(required(library, "scripts/native/paragraph-wrap.test.ts:14"));
    const face = new Uint8Array(readFileSync(new URL("../../fonts/gf-22.woff2", import.meta.url)))
      .buffer;
    const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
    const text = new SkiaParagraphText(owner.kit, fonts);
    const style = { family: "ui", size: 20, lineHeight: 1, wordBreak: "break-word" } as const;
    try {
      const label = "abcdefghijklmnop";
      const measured = text.measure(label, style, 32);
      expect(measured.lines).toBeGreaterThan(1);
      expect(measured.width).toBeLessThanOrEqual(32.001);
      expect(measured.minContentWidth).toBeGreaterThan(0);
      expect(measured.minContentWidth).toBeLessThan(32);
      expect(text.measure("alpha beta", style, 48).lines).toBe(2);
      expect(text.measure(label, { ...style, nowrap: true }, 32).lines).toBe(1);
      const layout = text.editingLayout(label, style, 32);
      try {
        for (let offset = 0; offset < label.length; offset++) {
          const caret = layout.caret(offset);
          expect(layout.hit(caret.left + 0.1, caret.top + caret.height / 2)).toBe(offset);
        }
      } finally {
        layout.dispose();
      }
    } finally {
      text.dispose();
      fonts.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);

nativeTest("native SkParagraph accepts distinct range slants and retires their shapes", () => {
  const owner = createNativeSkia(required(library, "scripts/native/paragraph-wrap.test.ts:48"));
  const face = new Uint8Array(readFileSync(new URL("../../fonts/gf-22.woff2", import.meta.url)))
    .buffer;
  const fonts = new NativeFontCollection(owner.kit, singleFaceFontAssets({ ui: face }));
  const text = new SkiaParagraphText(owner.kit, fonts);
  try {
    expect(owner.kit.FontSlant.Oblique.value).toBe(2);
    for (const fontStyle of ["normal", "italic", "oblique"] as const) {
      const layout = text.editingLayout(
        "abc",
        { family: "ui", size: 20, italic: true },
        200,
        owner.kit.BLACK,
        {
          state: {
            text: "abc",
            ranges: [{ start: 0, end: 3, format: { fontStyle, weight: 650 } }],
            links: [],
          },
        },
      );
      try {
        expect(layout.width).toBeGreaterThan(0);
        expect(layout.caret(1).height).toBeGreaterThan(0);
      } finally {
        layout.dispose();
      }
    }
  } finally {
    text.dispose();
    fonts.dispose();
    expect(owner.resources).toBe(0);
    owner.dispose();
  }
});
