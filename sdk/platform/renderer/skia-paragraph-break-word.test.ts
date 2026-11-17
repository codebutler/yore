import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { NativeFontCollection } from "./native-font-collection.ts";
import { SkiaParagraphText } from "./skia-paragraph.ts";
import type { SkiaApi } from "./skia-api.ts";
import { singleFaceFontAssets } from "../font-assets.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
test.skipIf(!library)(
  "break-word has matching native and CanvasKit Unicode label geometry",
  async () => {
    const { createNativeSkia } = await import("../native/skia/ffi.ts");
    const native = createNativeSkia(
      requireFixture(library, "skia-paragraph-break-word.test.ts:15: expected library"),
    );
    const web = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const face = new Uint8Array(
      readFileSync(new URL("../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    function measure(kit: SkiaApi) {
      const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }));
      const text = new SkiaParagraphText(kit, fonts);
      try {
        return [
          "abcdefghijklmnopqrstuvwxyzéabcdefghijklmnopqrstuvwxyz",
          "e\u0301".repeat(24),
          "alpha beta gamma",
        ].map((label) => {
          const style = { family: "ui", size: 16, wordBreak: "break-word" } as const;
          const narrow = text.measure(label, style, 64);
          expect(narrow.lines).toBeGreaterThan(1);
          expect(narrow.width).toBeLessThanOrEqual(64.001);
          expect(narrow.minContentWidth).toBeGreaterThan(0);
          expect(text.measure(label, { ...style, nowrap: true }, 64).lines).toBe(1);
          return narrow;
        });
      } finally {
        text.dispose();
        fonts.dispose();
      }
    }
    try {
      const actual = measure(native.kit),
        expected = measure(web);
      actual.forEach((value, i) => {
        expect(value.lines).toBe(expected[i].lines);
        expect(value.width).toBeCloseTo(expected[i].width, 3);
        expect(value.height).toBeCloseTo(expected[i].height, 3);
        expect(value.minContentWidth).toBeCloseTo(expected[i].minContentWidth, 3);
      });
      expect(native.resources).toBe(0);
    } finally {
      native.dispose();
    }
  },
);
