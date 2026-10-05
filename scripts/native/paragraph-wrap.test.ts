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
    const owner = createNativeSkia(library!);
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
