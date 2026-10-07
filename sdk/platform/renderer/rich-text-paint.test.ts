import { expect, test } from "bun:test";
import { richCssColor } from "./rich-css-color.ts";
import { RICH_TEXT_PAINT, resolveRichTextPaint } from "./rich-text-paint.ts";

const html = "http://www.w3.org/1999/xhtml";
const span = (style: string) => ({ namespace: html, tagName: "SPAN", attributes: { style } });
const context = {
  foreground: { token: "foreground", opacity: 1 } as const,
  parentSize: 14,
  block: false,
  css: richCssColor,
};

test("inline backgrounds layer: a translucent one shows the ones around it", () => {
  const outer = resolveRichTextPaint(RICH_TEXT_PAINT, span("background-color: yellow"), context);
  const translucent = resolveRichTextPaint(
    outer,
    span("background-color: rgba(255, 0, 0, 0.5)"),
    context,
  );
  expect(translucent.backgrounds).toEqual([
    { rgb: [255, 255, 0], opacity: 1 },
    { rgb: [255, 0, 0], opacity: 0.5 },
  ]);
  // An opaque one hides them; none keeps the parent's.
  expect(
    resolveRichTextPaint(translucent, span("background-color: blue"), context).backgrounds,
  ).toEqual([{ rgb: [0, 0, 255], opacity: 1 }]);
  expect(resolveRichTextPaint(translucent, span(""), context).backgrounds).toBe(
    translucent.backgrounds,
  );
  // A block's background is its box's paint, not its runs'.
  expect(
    resolveRichTextPaint(outer, span("background-color: blue"), { ...context, block: true })
      .backgrounds,
  ).toEqual([]);
});

test("sub and superscript shift by Chromium's offsets of the parent size, nested ones adding up", () => {
  const sub = { namespace: html, tagName: "SUB", attributes: {} };
  const sup = { namespace: html, tagName: "SUP", attributes: {} };
  const once = resolveRichTextPaint(RICH_TEXT_PAINT, sub, context);
  expect(once.baselineShift).toBeCloseTo(14 / 5 + 1);
  expect(
    resolveRichTextPaint(once, sup, { ...context, parentSize: 11.6 }).baselineShift,
  ).toBeCloseTo(14 / 5 + 1 - (11.6 / 3 + 1));
  expect(() => resolveRichTextPaint(RICH_TEXT_PAINT, span("vertical-align: 3px"), context)).toThrow(
    "vertical-align",
  );
});
