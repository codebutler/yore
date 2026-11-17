import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { RichParagraphSource } from "./rich-paragraph-source.ts";
import { RichTextWhitespace } from "./rich-text-whitespace.ts";

const parse = (html: string) =>
  parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;

test("admitted inline paragraphs map text, breaks and atomic objects to worker boundaries", () => {
  const root = parse('<p>a<b>β</b><br><img src="/img/clipart/a.svg">z</p><p>other</p>');
  const source = new RichParagraphSource(root, [0], (node) => node.tagName === "IMG");
  expect(source.text).toBe("aβ\n\ufffcz");
  expect(source.hardBreaks).toEqual([2]);
  expect(source.offset({ path: [0, 1, 0], offset: 1 })).toBe(2);
  expect(source.offset({ path: [0], offset: 3 })).toBe(3);
  for (let at = 0; at <= source.text.length; at++)
    for (const affinity of [-1, 1] as const)
      expect(source.offset(source.point(at, affinity))).toBe(at);
  expect(() => source.offset({ path: [0, 3], offset: 0 })).toThrow("outside atomic");
  expect(() => source.offset({ path: [1, 0], offset: 0 })).toThrow("outside this paragraph");
  expect(() => source.point(-1)).toThrow(RangeError);
});

test("empty paragraphs retain distinct structural paths without block-closing newlines", () => {
  const root = parse("<p></p><p></p>");
  for (let index = 0; index < 2; index++) {
    const source = new RichParagraphSource(root, [index], () => false);
    expect(source.text).toBe("");
    expect(source.point(0)).toEqual({ path: [index], offset: 0 });
  }
  expect(
    () =>
      new RichParagraphSource(parse("<blockquote><p>nested</p></blockquote>"), [0], () => false),
  ).toThrow("decomposition");
});

test("forced breaks differ from authored whitespace and terminal paragraph placeholders", () => {
  for (const [html, expected] of [
    ["a\nb", "a b"],
    ["a<br>b", "a\nb"],
    ["a<br>", "a"],
    ["<br>", ""],
    ["a<br><br>", "a\n"],
    ["a<br> ", "a"],
  ]) {
    const source = new RichParagraphSource(
      parse(`<p>${required(html, "expected HTML case")}</p>`),
      [0],
      () => false,
    );
    const projection = new RichTextWhitespace(source.text, "normal", source.hardBreaks);
    expect(projection.text).toBe(expected);
    for (let at = 0; at <= projection.text.length; at++)
      expect(projection.toDisplay(source.offset(source.point(projection.toSource(at))))).toBe(at);
  }
  expect(new RichTextWhitespace("a\n ", "pre-wrap", [1]).text).toBe("a\n ");
  expect(new RichTextWhitespace("a\n", "pre-wrap", [1]).text).toBe("a");
  expect(new RichTextWhitespace("a\n", "normal", [1]).toSource(1)).toBe(1);
  expect(new RichTextWhitespace("\n", "normal", [0]).toSource(0)).toBe(0);
  expect(() => new RichTextWhitespace("a\n", "normal", [1, 1])).toThrow(RangeError);
});
