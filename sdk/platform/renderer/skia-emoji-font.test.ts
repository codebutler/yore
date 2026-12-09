import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_FACES } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";

// Dotto Emoji (fonts/DottoEmoji.ttf, scripts/build-dotto-emoji-font.py) sits
// second in the text stacks, after the text face. These hold what that order
// relies on, on the Skia renderer: Dotto draws its emoji in colour ahead of
// the monochrome symbol faces, leaves a bare text-presentation symbol to
// them, reports an emoji it lacks as missing so the host's colour-emoji
// fallback takes it, and leaves the text face's line metrics alone.

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const read = (path: string) =>
  new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer;
const faces = {
  dotto: read(CORE_FONT_FACES.emoji.path),
  vt: read(CORE_FONT_FACES.vt323.path),
  spleen: read(CORE_FONT_FACES.spleen.path),
  symbols2: read(CORE_FONT_FACES.symbols2.path),
};

function render(
  text: string,
  stack: string[],
): { coloured: number; inked: number; missing: number[] } {
  const missing: number[] = [];
  const skia = new SkiaText(
    kit,
    { faces, stacks: { ui: stack } },
    { missingGlyphs: ({ codePoint }) => missing.push(codePoint) },
  );
  const surface = requireFixture(kit.MakeSurface(120, 40), "expected a surface");
  const paint = new kit.Paint();
  paint.setColor(kit.BLACK);
  try {
    surface.getCanvas().clear(kit.WHITE);
    skia.draw(surface.getCanvas(), text, { family: "ui", size: 28 }, 0, 0, 120, paint);
    const image = surface.makeImageSnapshot();
    try {
      const pixels = requireFixture(
        image.readPixels(0, 0, {
          width: 120,
          height: 40,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "expected pixels",
      );
      let coloured = 0,
        inked = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i] ?? 0,
          g = pixels[i + 1] ?? 0,
          b = pixels[i + 2] ?? 0;
        if (Math.max(r, g, b) - Math.min(r, g, b) > 80) coloured++;
        if (r < 128 && g < 128 && b < 128) inked++;
      }
      return { coloured, inked, missing };
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
    skia.dispose();
  }
}

const stack = ["vt", "dotto", "symbols2"];

test("Dotto draws its emoji in colour ahead of the monochrome faces", () => {
  // 👍 is also in Noto Sans Symbols 2, in monochrome: first in the stack wins.
  for (const emoji of ["😀", "👍", "❤️", "🏳️‍🌈"]) {
    const drawn = render(emoji, stack);
    expect({ emoji, missing: drawn.missing }).toEqual({ emoji, missing: [] });
    expect(drawn.coloured).toBeGreaterThan(40);
  }
  expect(render("👍", ["vt", "symbols2"]).coloured).toBe(0);
});

test("a bare text-presentation symbol falls through to the text faces", () => {
  const bare = render("❤", stack);
  expect(bare.missing).toEqual([]);
  expect(bare.coloured).toBe(0);
  expect(bare.inked).toBeGreaterThan(20);
});

test("an emoji Dotto lacks is reported missing for the host's colour fallback", () => {
  // 🇺🇸: Dotto ligates only its own flags; a leftover indicator is .notdef.
  expect(new Set(render("🇺🇸", stack).missing)).toEqual(new Set([0x1f1f8, 0x1f1fa]));
  expect(render("🦩", stack).missing).toEqual([0x1f9a9]);
  // A ZWJ sequence Dotto lacks goes to the fallback whole, even when Dotto
  // draws its parts (😮 and 💨): its ZWJ is .notdef.
  expect(render("😮", stack).missing).toEqual([]);
  expect(new Set(render("😮‍💨", stack).missing)).toEqual(new Set([0x1f62e, 0x1f4a8]));
});

test("Dotto keeps the text face's line metrics, empty lines included", () => {
  const skia = new SkiaText(kit, {
    faces,
    stacks: { ui: ["vt", "symbols2"], display: stack, mono: ["spleen"], code: ["spleen", "dotto"] },
  });
  try {
    // VT323 has Dotto's proportions (ascent 0.8 em, descent 0.2 em), so even
    // a natural line keeps its height. Spleen's are taller-set: a natural
    // line grows by a pixel when it holds an emoji, as with any fallback
    // face, and a set line height (a code editor's) holds it.
    for (const [without, withEmoji, size, lineHeight] of [
      ["ui", "display", 14, undefined],
      ["mono", "code", 16, 1.25],
    ] as const) {
      const plain = skia.measure("Hello", { size, family: without, lineHeight });
      expect(skia.measure("Hello", { size, family: withEmoji, lineHeight })).toEqual(plain);
      expect(skia.measure("", { size, family: withEmoji, lineHeight })).toEqual(
        skia.measure("", { size, family: without, lineHeight }),
      );
      expect(skia.measure("Hello 😀", { size, family: withEmoji, lineHeight }).height).toBe(
        plain.height,
      );
    }
  } finally {
    skia.dispose();
  }
});
