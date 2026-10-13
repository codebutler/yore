import { expect, test } from "bun:test";
import { htmlRichStretches, richStretchesHtml } from "./rich-text-stretches.ts";

test("stretches round-trip through the editor's HTML, lines as paragraphs", () => {
  const runs = [
    { text: "Hello ", bold: true },
    { text: "big", bold: true, italic: true },
    { text: "\nworld <&>", underline: true },
  ];
  const html = richStretchesHtml(runs);
  expect(html).toBe("<p><b>Hello </b><b><i>big</i></b></p><p><u>world &lt;&amp;&gt;</u></p>");
  expect(htmlRichStretches(html)).toEqual([
    { text: "Hello ", bold: true },
    { text: "big\n", bold: true, italic: true },
    { text: "world <&>", underline: true },
  ]);
});

test("empty lines survive; trailing ones are trimmed", () => {
  expect(htmlRichStretches(richStretchesHtml([{ text: "a\n\nb\n" }]))).toEqual([
    { text: "a\n\nb" },
  ]);
});

test("the editor's own markup reads back: spans, strong, em, divs and breaks", () => {
  expect(
    htmlRichStretches(
      '<div>x<span style="font-weight: 700">y</span></div><div><em>z</em><br></div>',
    ),
  ).toEqual([{ text: "x" }, { text: "y\n", bold: true }, { text: "z", italic: true }]);
});
