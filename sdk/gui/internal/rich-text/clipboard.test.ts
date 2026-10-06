import { expect, test } from "bun:test";
import { parseRichHtml, admitRichHtmlTree } from "./html.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import { cloneRichSelection } from "./clipboard.ts";
import { richSelectionPoints } from "./selection.ts";
const policy = wordProcessorPolicy(() => true);
const copy = (source: string, anchor: number, focus: number) => {
  const { root } = parseRichHtml(source, policy);
  const selection = richSelectionPoints(root, { anchor, focus });
  return admitRichHtmlTree(cloneRichSelection(root, selection), policy).html;
};
test("clipboard clones partial ancestors without changing the source", () => {
  expect(copy("<p><b>ab</b><i>cd</i></p>", 1, 3)).toBe("<b>b</b><i>c</i>");
  expect(copy("<p><b>ab</b><i>cd</i></p>", 3, 1)).toBe("<b>b</b><i>c</i>");
  expect(copy('<p><a href="page:x">abcd</a></p>', 1, 3)).toBe("bc");
  expect(copy("<p>ab</p><p>cd</p>", 1, 4)).toBe("<p>b</p><p>c</p>");
  expect(copy("<p>ab</p>", 1, 1)).toBe("");
});
test("clipboard structural boundaries retain empty cells and validate stale paths", () => {
  const { root, html } = parseRichHtml("<table><tr><td></td><td>x</td></tr></table>", policy);
  const row = [0, 0, 0];
  const fragment = cloneRichSelection(root, {
    anchor: { path: row, offset: 0 },
    focus: { path: row, offset: 1 },
  });
  expect(admitRichHtmlTree(fragment, policy).html).toBe("<td></td>");
  expect(admitRichHtmlTree(root, policy).html).toBe(html);
  expect(() =>
    cloneRichSelection(root, { anchor: { path: [99], offset: 0 }, focus: { path: [], offset: 0 } }),
  ).toThrow("path");
});
