import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richBlockFlow, type RichBlockFlow } from "./rich-block-flow.ts";

const rootFor = (html: string) =>
  parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;
function paragraphs(flow: RichBlockFlow): Extract<RichBlockFlow, { kind: "paragraph" }>[] {
  return flow.kind === "paragraph" ? [flow] : flow.children.flatMap(paragraphs);
}

test("mixed inline and block children retain original paths and container boundaries", () => {
  const root = rootFor("before<b>bold</b><p>middle</p>after<i>end</i>");
  const before = JSON.stringify(root);
  const flow = richBlockFlow(root, () => false);
  const items = paragraphs(flow);
  expect(items.map((item) => item.source.text)).toEqual(["beforebold", "middle", "afterend"]);
  expect(items.map(({ path, from, to }) => ({ path, from, to }))).toEqual([
    { path: [], from: 0, to: 2 },
    { path: [2], from: 0, to: 1 },
    { path: [], from: 3, to: 5 },
  ]);
  expect(items[2].source.point(0)).toEqual({ path: [3], offset: 0 });
  expect(items[2].source.offset({ path: [], offset: 3 })).toBe(0);
  expect(items[2].source.offset({ path: [], offset: 5 })).toBe(8);
  expect(() => items[2].source.offset({ path: [], offset: 2 })).toThrow("outside this paragraph");
  for (const item of items)
    for (let at = 0; at <= item.source.text.length; at++)
      expect(item.source.offset(item.source.point(at))).toBe(at);
  expect(JSON.stringify(root)).toBe(before);
});

test("nested blocks retain their hierarchy rather than flattening list and table semantics", () => {
  const root = rootFor(
    "<blockquote><p>first</p><ul><li>second</li><li><br></li></ul></blockquote>",
  );
  const flow = richBlockFlow(root, () => false);
  expect(flow.kind).toBe("block");
  if (flow.kind !== "block") throw new Error("Expected root flow");
  const quote = required(flow.children[0], "Expected quote child");
  expect(quote.kind).toBe("block");
  if (quote.kind !== "block") throw new Error("Expected quote flow");
  expect(quote.node).toBe(root.childNodes[0]);
  expect(quote.node.tagName).toBe("BLOCKQUOTE");
  const items = paragraphs(flow);
  expect(items.map((item) => item.source.text)).toEqual(["first", "second", "\n"]);
  expect(items[2].source.point(0)).toEqual({ path: [0, 1, 1], offset: 0 });
  expect(items[2].source.hardBreaks).toEqual([0]);
  const table = richBlockFlow(rootFor("<table><tr><td>a</td><td>b</td></tr></table>"), () => false);
  expect(paragraphs(table).map((item) => ({ text: item.source.text, path: item.path }))).toEqual([
    { text: "a", path: [0, 0, 0, 0] },
    { text: "b", path: [0, 0, 0, 1] },
  ]);
  expect(paragraphs(richBlockFlow(rootFor(""), () => false))[0].source.point(0)).toEqual({
    path: [],
    offset: 0,
  });
});

test("an inline wrapper containing blocks rejects until split-wrapper layout is supported", () => {
  const root = rootFor("<span>before<div>block</div>after</span>");
  expect(() => richBlockFlow(root, () => false)).toThrow("decomposition");
});
