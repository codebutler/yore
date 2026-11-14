import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaParagraphText } from "./skia-paragraph.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import { singleFaceFontAssets } from "../font-assets.ts";
import type { StyledTextState, TypographyState } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const makeText = () => {
  const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ ui: face }));
  return { fonts, text: new SkiaParagraphText(kit, fonts) };
};
const style: TypographyState = { family: "ui", size: 20, lineHeight: 1 };
const state = (
  text: string,
  ranges: StyledTextState["ranges"],
  links: StyledTextState["links"] = [],
) => ({ state: { text, ranges, links } }) as const;

test("a larger range grows its line; the strut is a minimum, not a clamp", () => {
  const { fonts, text } = makeText();
  try {
    const plain = text.measure("ab cd", style);
    const big = text.measure(
      "ab cd",
      style,
      undefined,
      state("ab cd", [{ start: 3, end: 5, format: { scale: 2 } }]),
    );
    expect(plain.height).toBe(20);
    expect(big.height).toBeGreaterThanOrEqual(40);
    expect(big.width).toBeGreaterThan(plain.width);
    // Mixed sizes share one line and one baseline.
    expect(big.lines).toBe(1);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("links hit-test by glyph; text outside a link is not a link", () => {
  const { fonts, text } = makeText();
  try {
    const styled = state("go here", [{ start: 3, end: 7, format: {}, link: 0 }], [{ href: "x:y" }]);
    const metrics = text.measure("go here", style, undefined, styled);
    const perChar = metrics.width / 7;
    expect(text.linkAt("go here", style, 200, styled, perChar * 5, 10)).toBe(0);
    expect(text.linkAt("go here", style, 200, styled, perChar * 0.5, 10)).toBeNull();
    // Past the end of the line is nothing, not the last glyph.
    expect(text.linkAt("go here", style, 200, styled, metrics.width + 30, 10)).toBeNull();
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("an icon is a 1em inline box drawn through the paint service", () => {
  const { fonts, text } = makeText();
  const surface = requireFixture(
    kit.MakeSurface(200, 60),
    "skia-styled-text.test.ts:66: expected kit.MakeSurface(200, 60)",
  );
  try {
    const value = "\uFFFC ok";
    const styled = state(value, [{ start: 0, end: 1, format: {}, icon: "warning" }]);
    const withIcon = text.measure(value, style, undefined, styled);
    const without = text.measure(" ok", style);
    expect(withIcon.width).toBeGreaterThan(without.width + 15);
    const icons: { name: string; width: number; height: number }[] = [];
    text.draw(surface.getCanvas(), value, style, 0, 0, 200, kit.WHITE, styled, {
      color: () => kit.WHITE,
      icon: (name, rect) => icons.push({ name, width: rect.width, height: rect.height }),
    });
    expect(icons).toEqual([{ name: "warning", width: 20, height: 20 }]);
  } finally {
    surface.delete();
    text.dispose();
    fonts.dispose();
  }
});

test("whitespace collapses across ranges like the plain path", () => {
  const { fonts, text } = makeText();
  try {
    const joined = text.measure("a b", style);
    const split = text.measure(
      "a   b",
      style,
      undefined,
      state("a   b", [{ start: 2, end: 5, format: { italic: true } }]),
    );
    expect(split.width).toBeCloseTo(joined.width, 3);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("a raised run is an inline box that keeps the line's advance", () => {
  const { fonts, text } = makeText();
  try {
    const plain = text.measure("x2", style);
    const raised = text.measure(
      "x2",
      style,
      undefined,
      state("x2", [{ start: 1, end: 2, format: { baseline: "super" } }]),
    );
    expect(raised.width).toBeCloseTo(plain.width, 3);
    expect(raised.lines).toBe(1);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

test("the word under a point, and nothing past the line", () => {
  const { fonts, text } = makeText();
  try {
    const value = "the quick fox";
    const metrics = text.measure(value, style);
    const perChar = metrics.width / value.length;
    expect(text.wordAt(value, style, 300, null, perChar * 6, 10)).toBe("quick");
    expect(text.wordAt(value, style, 300, null, perChar * 0.5, 10)).toBe("the");
    expect(text.wordAt(value, style, 300, null, metrics.width + 40, 10)).toBe("");
    const styled = state(value, [{ start: 4, end: 9, format: { weight: "bold" } }]);
    expect(text.wordAt(value, style, 300, styled, perChar * 6, 10)).toBe("quick");
  } finally {
    text.dispose();
    fonts.dispose();
  }
});

/** Lit pixels (count, mask and rightmost column) of text drawn white on black. */
function ink(
  draw: (canvas: ReturnType<NonNullable<ReturnType<typeof kit.MakeSurface>>["getCanvas"]>) => void,
) {
  const surface = requireFixture(
    kit.MakeSurface(120, 40),
    "skia-styled-text.test.ts:140: expected kit.MakeSurface(120, 40)",
  );
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.BLACK);
    draw(canvas);
    const image = surface.makeImageSnapshot();
    const pixels = image.readPixels(0, 0, {
      width: 120,
      height: 40,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    }) as Uint8Array;
    image.delete();
    let lit = 0;
    let right = -1;
    const mask = new Uint8Array(120 * 40);
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i] > 128) {
        lit++;
        right = Math.max(right, (i / 4) % 120);
        mask[i / 4] = 1;
      }
    return { lit, right, mask };
  } finally {
    surface.delete();
  }
}

test("bold in a face with no bold cut is faux bold: the glyph doubled one pixel right", () => {
  const { fonts, text } = makeText();
  try {
    const plain = ink((c) => text.draw(c, "Hi", style, 0, 0, 120, kit.WHITE));
    const bold = ink((c) => text.draw(c, "Hi", { ...style, weight: "bold" }, 0, 0, 120, kit.WHITE));
    expect(bold.right).toBe(plain.right + 1);
    // Exactly the DOM's faux bold (`font-synthesis-weight: none` plus a 1px
    // text shadow): the regular glyph and its copy one pixel right, with no
    // synthetic emboldening of the face underneath.
    const doubled = plain.mask.map((on, i) => (on || (i % 120 > 0 && plain.mask[i - 1]) ? 1 : 0));
    expect(bold.mask).toEqual(doubled);
    // A bold run draws the same way.
    const run = ink((c) =>
      text.draw(
        c,
        "Hi",
        style,
        0,
        0,
        120,
        kit.WHITE,
        state("Hi", [{ start: 0, end: 2, format: { weight: "bold" } }]),
        { color: () => kit.WHITE, icon: () => {} },
      ),
    );
    expect(run).toEqual(bold);
  } finally {
    text.dispose();
    fonts.dispose();
  }
});
