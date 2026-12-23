import { expect, test } from "bun:test";
import { encodeRichTextDocument, richTextDocumentPolicy } from "../gui/rich-text-codec.ts";
import { parseRichHtml } from "./renderer/rich-text-html.ts";
import { pageLines } from "./page-text.ts";

const HTML =
  '<h1>To  do</h1><p title="a > b">Milk &amp;\n <b>bread</b></p>' +
  "<ul><li>One<li>Two</ul><style>p{}</style><p>a < b<br>end</p>";

test("the words of a page, line by line, in both its forms", () => {
  expect(pageLines(HTML, 48)).toEqual(["To do", "Milk x bread", "One", "Two", "a < b", "end"]);
  const policy = richTextDocumentPolicy(() => false);
  const tree = encodeRichTextDocument(parseRichHtml(HTML, policy).root, policy);
  expect(pageLines(tree, 48)).toEqual(["To do", "Milk & bread", "One", "Two", "a < b", "end"]);
  expect(pageLines("Yes<!-- <p>no</p> --> it is", 48)).toEqual(["Yes it is"]);
  expect(pageLines(HTML, 2)).toEqual(["To do", "Milk x bread"]);
});

test("a page cut off anywhere gives what came before", () => {
  const policy = richTextDocumentPolicy(() => false);
  for (const whole of [HTML, encodeRichTextDocument(parseRichHtml(HTML, policy).root, policy)])
    for (let end = 0; end <= whole.length; end++) pageLines(whole.slice(0, end), 48);
  expect(pageLines("<p>Milk</p><p>Br", 48)).toEqual(["Milk", "Br"]);
});

test("a page made to be slow is not", () => {
  const n = 200_000;
  const begun = performance.now();
  for (const made of [
    "<div>".repeat(n),
    "<".repeat(n),
    "<p title='".repeat(n),
    "<!--".repeat(n),
    "a<i>".repeat(n),
    "<style>".repeat(n),
    "&".repeat(n),
    " ".repeat(n) + "x",
    'YORE-RICH-TEXT\n"' + '\\"'.repeat(n),
    "YORE-RICH-TEXT\n" + '{"childNodes":['.repeat(n),
    "YORE-RICH-TEXT\n" + '"data":"a",'.repeat(n),
  ])
    pageLines(made, 48);
  // Each is a pass over at most a few megabytes; quadratic work takes minutes.
  expect(performance.now() - begun).toBeLessThan(5000);
});
