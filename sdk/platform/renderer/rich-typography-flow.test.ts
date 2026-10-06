import { expect, test } from "bun:test";
import { parseRichHtml } from "../../gui/internal/rich-text/html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richTypographyFlow, type RichTypographyFlow } from "./rich-typography-flow.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import type { RichTypographyEnvironment } from "./rich-text-typography.ts";
const initial = {
  families: parseRichFontFamilies("serif"),
  size: 14,
  lineHeight: 1.5,
  weight: 400,
  style: "normal",
};
const host: RichTypographyEnvironment = {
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
function paragraphs(
  flow: RichTypographyFlow,
): Extract<RichTypographyFlow, { kind: "paragraph" }>[] {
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
  const flow = richTypographyFlow(root, initial, host, () => false);
  const [before, heading, after] = paragraphs(flow);
  expect([before.source.text, heading.source.text, after.source.text]).toEqual([
    "before",
    "A small bold\nend",
    "after",
  ]);
  expect(heading.typography.size).toBe(25.2);
  expect(
    heading.runs.map((run) => [
      run.kind,
      run.start,
      run.end,
      run.typography.size,
      run.typography.weight,
    ]),
  ).toEqual([
    ["text", 0, 2, 25.2, 700],
    ["text", 2, 8, 12.6, 700],
    ["text", 8, 12, 12.6, 900],
    ["break", 12, 13, 25.2, 700],
    ["text", 13, 16, 25.2, 700],
  ]);
  expect(heading.runs[2].typography.families).toEqual(parseRichFontFamilies("Arial"));
  expect(heading.runs[2].path).toEqual([1, 1, 1, 0]);
  expect(heading.source.offset({ path: heading.runs[2].path, offset: 2 })).toBe(10);
  expect(after.runs[0].path).toEqual([2]);
  expect(JSON.stringify(root)).toBe(original);
});

test("typography flow retains list/table ancestry and explicit atomic objects", () => {
  const root = parse(
    '<blockquote><ul><li><b>x</b><img class="clipart" src="/img/clipart/a.svg"><br></li></ul><table><tr><td>cell</td></tr></table><p></p></blockquote>',
  );
  const flow = richTypographyFlow(root, initial, host, (node) => node.tagName === "IMG");
  const items = paragraphs(flow);
  expect(items.map((item) => item.source.text)).toEqual(["x\ufffc\n", "cell", ""]);
  expect(items[0].runs.map((run) => run.kind)).toEqual(["text", "embed", "break"]);
  expect(items[0].runs[1]).toMatchObject({ start: 1, end: 2, path: [0, 0, 0, 1] });
  expect(items[1].typography.style).toBe("italic");
  expect(items[2].runs).toEqual([]);
  if (flow.kind !== "block" || flow.children[0].kind !== "block")
    throw new Error("Missing block ancestry");
  expect(
    flow.children[0].children.map((child) =>
      child.kind === "block" ? child.node.tagName : child.kind,
    ),
  ).toEqual(["UL", "TABLE", "P"]);
});
