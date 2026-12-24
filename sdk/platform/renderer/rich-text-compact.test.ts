import { expect, test } from "bun:test";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { compactRichTree, richLookInEffect } from "./rich-text-compact.ts";
import { parseRichHtml, richOuterHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

const policy = wordProcessorPolicy(() => false);
const parse = (html: string) => parseRichHtml(html, policy).root;
const htmlOf = (root: RichTextTreeNode) =>
  parseRichHtml(root.childNodes.map(richOuterHtml).join(""), policy).html;
const compact = (html: string) => htmlOf(compactRichTree(parse(html)));
const depth = (node: RichTextTreeNode): number => 1 + Math.max(0, ...node.childNodes.map(depth));
const bold = 'style="font-weight:bold"';
const normal = 'style="font-weight:normal"';

test("a span inside one of the same look goes, and its text joins", () => {
  const root = compactRichTree(
    parse(`<p>a<span ${bold}>w<span ${bold}>x<span ${bold}>y</span></span></span>b</p>`),
  );
  expect(htmlOf(root)).toBe(`<p>a<span ${bold}>wxy</span>b</p>`);
  expect(root.childNodes[0]?.childNodes[1]?.childNodes).toHaveLength(1);
});

test("a look that is switched on and off is spans in a row, the inner one winning", () => {
  expect(
    compact(
      `<p><span ${bold}>x<span ${normal}>y<span ${bold}>z</span>v</span>u<span style="color:red">c</span></span></p>`,
    ),
  ).toBe(
    `<p><span ${bold}>x</span><span ${normal}>y</span><span ${bold}>z</span><span ${normal}>v</span><span ${bold}>u</span><span style="font-weight:bold;color:red">c</span></p>`,
  );
  let deep = "";
  for (let level = 0; level < 600; level++)
    deep = `<span ${level % 2 ? bold : normal}>a${deep}</span>`;
  expect(depth(compactRichTree(parse(`<p>${deep}</p>`)))).toBe(4);
});

test("either way of saying a colour replaces the other", () => {
  const theme = 'data-yore-text-color=\'{"token":"accent","opacity":1}\'';
  const colors = compactRichTree(
    parse(
      `<p><span style="color:red">x<span ${theme}>y<span style="color:red">z</span></span></span></p>`,
    ),
  ).childNodes[0]?.childNodes.map((node) => Object.keys(node.attributes));
  expect(colors).toEqual([["style"], ["data-yore-text-color"], ["style"]]);
});

test("the same look inside an underline goes too, and a span that says nothing", () => {
  expect(compact(`<p><span ${bold}><u>x<span ${bold}>y</span></u></span></p>`)).toBe(
    `<p><span ${bold}><u>xy</u></span></p>`,
  );
  expect(compact("<p>a<span>b</span>c</p>")).toBe("<p>abc</p>");
});

for (const [what, html] of [
  ["a direction", `<p><span ${bold}>x<span dir="rtl" ${bold}>y</span></span></p>`],
  ["a class", `<p><span ${bold}>x<span class="note" ${bold}>y</span></span></p>`],
  ["a link", `<p><span ${bold}><a href="https://a.test/">x</a></span></p>`],
  [
    "a look inside a link, which has its own colour",
    '<p><span style="color:red"><a href="https://a.test/"><span style="color:red">x</span></a></span></p>',
  ],
  [
    "a size by the text around",
    '<p><span style="font-size:1.5em">x<span style="font-size:1.5em">y</span></span></p>',
  ],
  [
    "a smaller size, whose line is as high as the larger one's",
    '<p><span style="font-size:40px"><span style="font-size:10px">y</span></span></p>',
  ],
  [
    "a background, which would be painted twice",
    '<p><span style="background-color:rgba(255,0,0,.5)">x<span style="background-color:rgba(255,0,0,.5)">y</span></span></p>',
  ],
  [
    "a colour mixed with the one around",
    '<p><span style="color:color-mix(in srgb, currentcolor, red)">x<span style="color:color-mix(in srgb, currentcolor, red)">y</span></span></p>',
  ],
  ["an inherited look", `<p><span ${bold}>x<span style="font-weight:inherit">y</span></span></p>`],
  ["an empty styled span", `<p><span ${bold}></span></p>`],
] as const)
  test(`${what} stays as it is`, () => {
    expect(compact(html)).toBe(parseRichHtml(html, policy).html);
  });

test("a look is in effect only where the caret's own text has all of it", () => {
  const root = parse(`<p><span style="font-weight:bold;font-style:italic">x</span>y</p>`);
  const inside = { path: [0, 0, 0], offset: 1 };
  expect(richLookInEffect(root, inside, { style: "font-weight: bold" })).toBe(true);
  expect(richLookInEffect(root, inside, { style: "font-weight: normal" })).toBe(false);
  expect(richLookInEffect(root, inside, { style: "color: red" })).toBe(false);
  expect(richLookInEffect(root, { path: [0, 1], offset: 0 }, { style: "font-weight: bold" })).toBe(
    false,
  );
});
