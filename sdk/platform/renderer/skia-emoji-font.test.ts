import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_FACES } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";

// Yoremoji (fonts/Yoremoji.ttf, scripts/build-yoremoji-font.py) sits
// second in the text stacks, after the text face. These hold what that order
// relies on, on the Skia renderer: Yoremoji draws its emoji in colour ahead of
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
  [CORE_FONT_FACES.emoji.id]: read(CORE_FONT_FACES.emoji.path),
  vt: read(CORE_FONT_FACES.vt323.path),
  spleen: read(CORE_FONT_FACES.spleen.path),
  symbols2: read(CORE_FONT_FACES.symbols2.path),
};

function renderAll(texts: string[], stack: string[]) {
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
    return texts.map((text) => {
      surface.getCanvas().clear(kit.WHITE);
      skia.draw(surface.getCanvas(), text, { family: "ui", size: 28 }, 0, 4, 120, paint);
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
          inked = 0,
          overflow = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i] ?? 0,
            g = pixels[i + 1] ?? 0,
            b = pixels[i + 2] ?? 0;
          if (Math.max(r, g, b) - Math.min(r, g, b) > 80) coloured++;
          if ((i / 4) % 120 >= 33 && g < 200) overflow++;
          if (r < 128 && g < 128 && b < 128) inked++;
        }
        return { coloured, inked, overflow, missing: missing.splice(0) };
      } finally {
        image.delete();
      }
    });
  } finally {
    paint.delete();
    surface.dispose();
    skia.dispose();
  }
}

function render(text: string, stack: string[]) {
  return requireFixture(renderAll([text], stack)[0], "expected a render");
}

const stack = ["vt", CORE_FONT_FACES.emoji.id, "symbols2"];

test("Yoremoji draws its emoji in colour ahead of the monochrome faces", () => {
  // 👍 is also in Noto Sans Symbols 2, in monochrome: first in the stack wins.
  for (const emoji of ["😀", "👍", "❤️", "🏳️‍🌈"]) {
    const drawn = render(emoji, stack);
    expect({ emoji, missing: drawn.missing }).toEqual({ emoji, missing: [] });
    expect(drawn.coloured).toBeGreaterThan(40);
  }
  expect(render("👍", ["vt", "symbols2"]).coloured).toBe(0);
});

test("each mapped Yoremoji sequence renders ink without fallback", () => {
  const map = JSON.parse(
    readFileSync(
      new URL("../../../img/icons/yore/yoremoji/emoji-map.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
  const inventory = JSON.parse(
    readFileSync(new URL("../../../data/macos-emoji.json", import.meta.url), "utf8"),
  ) as { groups: Record<string, [string, string][]>; tested: number };
  const entries = Object.values(inventory.groups)
    .flat()
    .map(([emoji]) => emoji);
  expect(entries).toHaveLength(inventory.tested);
  expect(Object.keys(map).sort()).toEqual([...entries].sort());
  expect(new Set(Object.values(map)).size).toBe(inventory.tested);
  for (const [index, drawn] of renderAll(entries, stack).entries()) {
    const emoji = entries[index];
    expect({ emoji, missing: drawn.missing }).toEqual({ emoji, missing: [] });
    // At 28px the advance is 32px. A failed ligature can leave two valid
    // glyphs side by side with no missing-glyph warning.
    expect(drawn.overflow, emoji).toBe(0);
    expect(drawn.inked + drawn.coloured, emoji).toBeGreaterThan(0);
  }
}, 30000);

test("a bare text-presentation symbol falls through to the text faces", () => {
  const bare = render("❤", stack);
  expect(bare.missing).toEqual([]);
  expect(bare.coloured).toBe(0);
  expect(bare.inked).toBeGreaterThan(20);
});

test("explicit emoji presentation wins over a text face that also has the base character", () => {
  for (const symbol of ["©", "®", "™"]) {
    const emoji = symbol + "\ufe0f";
    const drawn = render(emoji, stack);
    expect(drawn).toEqual(render(emoji, [CORE_FONT_FACES.emoji.id]));
    expect(drawn.inked).not.toBe(render(symbol, stack).inked);
  }
});

test("an emoji Yoremoji lacks is reported missing for the host's colour fallback", () => {
  // Unassigned regional pair and an unsupported combination of known emoji.
  expect(new Set(render("🇿🇿", stack).missing)).toEqual(new Set([0x1f1ff]));
  expect(render("😮", stack).missing).toEqual([]);
  expect(new Set(render("😮‍🧀", stack).missing)).toEqual(new Set([0x1f62e, 0x1f9c0]));
});

test("Yoremoji keeps the text face's line metrics, empty lines included", () => {
  const skia = new SkiaText(kit, {
    faces,
    stacks: {
      ui: ["vt", "symbols2"],
      display: stack,
      mono: ["spleen"],
      code: ["spleen", CORE_FONT_FACES.emoji.id],
    },
  });
  try {
    // VT323 has Yoremoji's proportions (ascent 0.8 em, descent 0.2 em), so even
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
