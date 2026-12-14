import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { createNativeSkia } from "../native/skia/ffi.ts";
import type { SkiaApi } from "./skia-api.ts";
import { SkiaText } from "./skia-text.ts";
import { formatMissingGlyph, type MissingGlyph } from "./skia-paragraph.ts";
import { loadCoreFontAssets, CORE_FONT_FACES } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const core = await loadCoreFontAssets((path) =>
  fixturePromise(
    () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
  ),
);

// Exercise an actual missing emoji by loading a text-only stack.
const fonts = {
  ...core,
  stacks: { ui: core.stacks.ui?.filter((id) => id !== CORE_FONT_FACES.emoji.id) ?? [] },
};

/** Dark pixels drawing `value` in the ui stack, black on white. */
function ink(text: SkiaText, value: string, skia: SkiaApi = kit): number {
  const surface = requireFixture(
    skia.MakeSurface(200, 40),
    "skia-missing-glyph.test.ts:21: expected skia.MakeSurface(200, 40)",
  );
  const paint = new skia.Paint();
  paint.setColor(skia.BLACK);
  try {
    const canvas = surface.getCanvas();
    canvas.clear(skia.WHITE);
    text.draw(canvas, value, { family: "ui", size: 20 }, 0, 0, 200, paint);
    const pixels = requireFixture(
      canvas.readPixels(0, 0, {
        width: 200,
        height: 40,
        colorType: skia.ColorType.RGBA_8888,
        alphaType: skia.AlphaType.Unpremul,
        colorSpace: skia.ColorSpace.SRGB,
      }),
      "skia-missing-glyph.test.ts:28: expected canvas.readPixels(0, 0, { width: 200, height: 40, colorType: skia.ColorType.RGBA_8888, alphaType: skia.AlphaType.Unpremul, colorSpace: skia.ColorSpace",
    );
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 128) dark++;
    return dark;
  } finally {
    paint.delete();
    surface.dispose();
  }
}

// The native binding needs its built library; without one only CanvasKit runs.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const hosts: [string, () => { skia: SkiaApi; dispose(): void }][] = [
  ["CanvasKit", () => ({ skia: kit, dispose() {} })],
  ...(library
    ? [
        [
          "the native binding",
          () => {
            const owner = createNativeSkia(library);
            return {
              skia: owner.kit,
              dispose: () => {
                owner.dispose();
              },
            };
          },
        ] as [string, () => { skia: SkiaApi; dispose(): void }],
      ]
    : []),
];

// This fixture has neither CJK nor colour emoji coverage, and a
// Skia host may have no OS font to fall back on (the browser's canvas mode).
// Such text must still lay out and paint, never take the frame down.
test.each(hosts)(
  "an emoji and a CJK character lay out and paint as missing-glyph boxes on %s",
  (_, host) => {
    const reported: MissingGlyph[] = [];
    const owner = host();
    const { skia } = owner;
    const dispose = owner.dispose.bind(owner);
    const text = new SkiaText(skia, fonts, { missingGlyphs: (missing) => reported.push(missing) });
    try {
      const plain = text.measure("ab", { family: "ui", size: 20 });
      const mixed = text.measure("a🦩仮b", { family: "ui", size: 20 });
      expect(mixed.width).toBeGreaterThan(plain.width);
      // Each box has ink of its own: far more than the two letters alone. The
      // paint builds the paragraph again after its measure: Skia's shaping cache
      // must keep what the measure found missing (#1557).
      expect(ink(text, "a🦩仮b", skia)).toBeGreaterThan(ink(text, "ab", skia) + 60);
      // Reported once per character, however often it is measured or drawn.
      expect(reported).toEqual([
        { codePoint: 0x4eee, family: "ui" },
        { codePoint: 0x1f9a9, family: "ui" },
      ]);
      expect(formatMissingGlyph(reported[1])).toBe(
        "[skia-text] U+1F9A9 (🦩) has no glyph in font ui: drawn as a missing-glyph box. " +
          "Reported once per character.",
      );
    } finally {
      text.dispose();
      dispose();
    }
  },
);

test("a throwing sink never fails layout", () => {
  const text = new SkiaText(kit, fonts, {
    missingGlyphs: () => {
      throw new Error("sink failed");
    },
  });
  try {
    expect(text.measure("文", { family: "ui", size: 20 }).width).toBeGreaterThan(0);
  } finally {
    text.dispose();
  }
});

test("a late CJK face replaces tofu and covers Han, kana, and Hangul", async () => {
  const reported: MissingGlyph[] = [];
  const text = new SkiaText(kit, fonts, { missingGlyphs: (missing) => reported.push(missing) });
  try {
    const before = ink(text, "仮");
    expect(reported).toContainEqual({ codePoint: 0x4eee, family: "ui" });
    const cjk = new Uint8Array(
      readFileSync(new URL("../../../fonts/NotoSansCJKjp-Regular.otf", import.meta.url)),
    ).buffer;
    await text.registerFallbackFont("noto-cjk", cjk);
    const after = ink(text, "仮");
    expect(after).not.toBe(before);
    text.measure("中文かな한글", { family: "ui", size: 20 });
    expect(reported).toEqual([{ codePoint: 0x4eee, family: "ui" }]);
    text.measure("🦩", { family: "ui", size: 20 });
    expect(reported.at(-1)).toEqual({ codePoint: 0x1f9a9, family: "ui" });
    expect(text.fontFamilies("ui").at(-1)).toBe("noto-cjk");
  } finally {
    text.dispose();
  }
});

test("a late color emoji face covers classic and newer emoji", async () => {
  const reported: MissingGlyph[] = [];
  const text = new SkiaText(kit, fonts, { missingGlyphs: (missing) => reported.push(missing) });
  try {
    const before = ink(text, "🫩");
    expect(reported).toEqual([{ codePoint: 0x1fae9, family: "ui" }]);
    const emoji = new Uint8Array(
      readFileSync(new URL("../../../fonts/Noto-COLRv1.ttf", import.meta.url)),
    ).buffer;
    await text.registerFallbackFont("noto-color-emoji", emoji);
    const after = ink(text, "🫩");
    expect(after).not.toBe(before);
    text.measure("😀🚀🫠👩‍👩‍👧‍👦🏳️‍🌈🫩", { family: "ui", size: 20 });
    expect(reported).toEqual([{ codePoint: 0x1fae9, family: "ui" }]);
    expect(text.fontFamilies("ui").at(-1)).toBe("noto-color-emoji");
  } finally {
    text.dispose();
  }
});
