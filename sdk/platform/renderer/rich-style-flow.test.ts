import { richParagraphLayoutStyle } from "./rich-text-style.ts";
import { required } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richStyleFlow, type RichStyleFlow } from "./rich-style-flow.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import type { RichStyleEnvironment } from "./rich-style-flow.ts";
import { richCssColor } from "./rich-css-color.ts";
const initial = {
  paragraph: { alignment: "start", direction: "ltr" },
  foreground: { token: "foreground", opacity: 1 } as const,
  families: parseRichFontFamilies("serif"),
  size: 14,
  lineHeight: 1.5,
  weight: 400,
  style: "normal",
};
const host: RichStyleEnvironment = {
  foreground: () => ({
    initial: { rgb: [0, 0, 0], opacity: 1 },
    link: { rgb: [0, 0, 238], opacity: 1 },
    mark: { rgb: [0, 0, 0], opacity: 1 },
    css: richCssColor,
  }),
  initialFamilies: parseRichFontFamilies("Times"),
  monoFamilies: parseRichFontFamilies("monospace"),
  metrics: () => ({
    rootSize: 16,
    absoluteSizes: {
      "xx-small": 9,
      "x-small": 10,
      small: 13,
      medium: 16,
      large: 18,
      "x-large": 24,
      "xx-large": 32,
      "xxx-large": 48,
    },
  }),
};
function paragraphs(flow: RichStyleFlow): Extract<RichStyleFlow, { kind: "paragraph" }>[] {
  return flow.kind === "paragraph" ? [flow] : flow.children.flatMap(paragraphs);
}
const parse = (html: string) =>
  parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;

test("typography flow preserves original source spans through nested fonts and anonymous paragraphs", () => {
  const root = parse(
    'before<h1>A <span style="font-size:50%;font-family:Arial">small <b>bold</b></span><br>end</h1>after',
  );
  const original = JSON.stringify(root);
  const flow = richStyleFlow(root, initial, host, () => false);
  const [before, heading, after] = paragraphs(flow);
  expect([before.source.text, heading.source.text, after.source.text]).toEqual([
    "before",
    "A small bold\nend",
    "after",
  ]);
  expect(heading.computed.size).toBe(25.2);
  expect(
    heading.runs.map((run) => [
      run.kind,
      run.start,
      run.end,
      run.computed.size,
      run.computed.weight,
    ]),
  ).toEqual([
    ["text", 0, 2, 25.2, 700],
    ["text", 2, 8, 12.6, 700],
    ["text", 8, 12, 12.6, 900],
    ["break", 12, 13, 25.2, 700],
    ["text", 13, 16, 25.2, 700],
  ]);
  expect(heading.runs[2].computed.families).toEqual(parseRichFontFamilies("Arial"));
  expect(heading.runs[2].path).toEqual([1, 1, 1, 0]);
  expect(heading.source.offset({ path: heading.runs[2].path, offset: 2 })).toBe(10);
  expect(after.runs[0].path).toEqual([2]);
  expect(JSON.stringify(root)).toBe(original);
});

test("typography flow retains list/table ancestry and explicit atomic objects", () => {
  const root = parse(
    '<blockquote><ul><li><b>x</b><img class="clipart" src="/img/clipart/a.svg"><br></li></ul><table><tr><td>cell</td></tr></table><p></p></blockquote>',
  );
  const flow = richStyleFlow(root, initial, host, (node) => node.tagName === "IMG");
  const items = paragraphs(flow);
  expect(items.map((item) => item.source.text)).toEqual(["x\ufffc\n", "cell", ""]);
  expect(required(items[0], "expected first style paragraph").runs.map((run) => run.kind)).toEqual([
    "text",
    "embed",
    "break",
  ]);
  expect(required(items[0].runs[1], "expected embedded art run")).toMatchObject({
    start: 1,
    end: 2,
    path: [0, 0, 0, 1],
  });
  expect(required(items[1], "expected second style paragraph").computed.style).toBe("italic");
  expect(required(items[2], "expected final style paragraph").runs).toEqual([]);
  if (flow.kind !== "block") throw new Error("Missing block ancestry");
  const firstChild = required(flow.children[0], "Missing first style child");
  if (firstChild.kind !== "block") throw new Error("Missing block ancestry");
  expect(
    firstChild.children.map((child) => (child.kind === "block" ? child.node.tagName : child.kind)),
  ).toEqual(["UL", "TABLE", "P"]);
});

test("style flow carries inherited semantic foreground beside each source run", () => {
  const root = parse(
    '<blockquote>quote <span style="color:#123456">authored <i>child</i></span><a href="#target">link</a></blockquote>',
  );
  const [paragraph] = paragraphs(richStyleFlow(root, initial, host, () => false));
  expect(paragraph.computed.foreground).toEqual({ token: "foreground", opacity: 0.7 });
  expect(paragraph.runs.map((run) => run.computed.foreground)).toEqual([
    { token: "foreground", opacity: 0.7 },
    { rgb: [18, 52, 86], opacity: 1 },
    { rgb: [18, 52, 86], opacity: 1 },
    { token: "accent", opacity: 1 },
  ]);
  expect(paragraph.runs.map((run) => run.computed.style)).toEqual([
    "italic",
    "italic",
    "italic",
    "italic",
  ]);
  expect(paragraph.source.text).toBe("quote authored childlink");
});

test("style flow retains inherited paragraph direction and logical alignment", () => {
  const flow = richStyleFlow(
    parse(
      '<div dir="rtl"><p>first</p><p style="text-align:end">second</p><p dir="ltr" align="right">third <span dir="rtl">inline</span></p></div>',
    ),
    initial,
    host,
    () => false,
  );
  const blocks = paragraphs(flow);
  expect(blocks.map((value) => richParagraphLayoutStyle(value.computed.paragraph))).toEqual([
    { direction: "rtl", align: "right" },
    { direction: "rtl", align: "left" },
    { direction: "ltr", align: "right" },
  ]);
  expect(blocks[2].runs.map((run) => run.computed.paragraph.direction)).toEqual(["ltr", "rtl"]);
  expect(blocks.map((value) => value.source.text)).toEqual(["first", "second", "third inline"]);
});

test("paragraph projection keeps unresolved direction explicit and captures root context", () => {
  const context = { alignment: "start", direction: "rtl" };
  const flow = richStyleFlow(
    parse('<p>root</p><p dir="auto">auto</p><p style="text-align:match-parent">context</p>'),
    { ...initial, paragraph: context },
    host,
    () => false,
  );
  context.direction = "ltr";
  const blocks = paragraphs(flow);
  expect(richParagraphLayoutStyle(blocks[0].computed.paragraph)).toEqual({
    direction: "rtl",
    align: "right",
  });
  expect(() => richParagraphLayoutStyle(blocks[1].computed.paragraph)).toThrow(
    "direction requires document context",
  );
  expect(() => richParagraphLayoutStyle(blocks[2].computed.paragraph)).toThrow(
    "alignment requires document context",
  );
});
