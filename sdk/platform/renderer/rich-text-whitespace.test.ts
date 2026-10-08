import { expect, test } from "bun:test";
import { RichTextWhitespace } from "./rich-text-whitespace.ts";

test("normal rich paragraphs preserve authored whitespace with explicit boundary affinity", () => {
  const map = new RichTextWhitespace("  a \t\nb  ");
  expect(map.text).toBe("a b");
  expect(map.toSource(0, -1)).toBe(0);
  expect(map.toSource(0, 1)).toBe(2);
  expect(map.toSource(1)).toBe(3);
  expect(map.toSource(2)).toBe(6);
  expect(map.toSource(3, -1)).toBe(7);
  expect(map.toSource(3, 1)).toBe(9);
  expect(map.toDisplay(4, -1)).toBe(1);
  expect(map.toDisplay(4, 1)).toBe(2);
  expect(map.toDisplay(1)).toBe(0);
  expect(map.toDisplay(8)).toBe(3);
});

test("Unicode and preserved rich text retain UTF-16 identity", () => {
  const source = "a\u00a0\u2003👩🏽‍💻 אבג";
  for (const mode of ["normal", "pre-wrap"] as const) {
    const map = new RichTextWhitespace(source, mode);
    expect(map.text).toBe(source);
    for (let at = 0; at <= source.length; at++) {
      expect(map.toSource(at)).toBe(at);
      expect(map.toDisplay(at)).toBe(at);
    }
  }
  const preserved = new RichTextWhitespace(" \t\n a \r\n", "pre-wrap");
  expect(preserved.text).toBe(preserved.source);
});

test("empty and entirely collapsed paragraphs retain both source edges", () => {
  for (const source of ["", " \n\t "]) {
    const map = new RichTextWhitespace(source);
    expect(map.text).toBe("");
    expect(map.toSource(0, -1)).toBe(0);
    expect(map.toSource(0, 1)).toBe(source.length);
    for (let at = 0; at <= source.length; at++) expect(map.toDisplay(at)).toBe(0);
    expect(() => map.toSource(1)).toThrow(RangeError);
    expect(() => map.toDisplay(-1)).toThrow(RangeError);
  }
});

test("white space collapses across a floated box's anchor, not an inline one's", () => {
  // "Text [float] after": one space, before the anchor (Chromium's layout).
  const floated = new RichTextWhitespace("Text ￼ after", "normal", [], [5]);
  expect(floated.text).toBe("Text ￼after");
  expect(floated.toDisplay(7)).toBe(6);
  expect(floated.toSource(6, 1)).toBe(7);
  const inline = new RichTextWhitespace("Text ￼ after");
  expect(inline.text).toBe("Text ￼ after");
  // At a line's edges a float does not keep a space alive.
  expect(new RichTextWhitespace("￼ a ￼", "normal", [], [0, 4]).text).toBe("￼a￼");
  expect(new RichTextWhitespace("a ￼￼ b", "normal", [], [2, 3]).text).toBe("a ￼￼b");
});
