import { expect, test } from "bun:test";
import { parseRichHtml, admitRichHtmlTree } from "../../../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import { cloneRichSelection, cloneRichInlineContext } from "./clipboard.ts";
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

test("inline clipboard context retains partial links and emphasis without their block", () => {
  const source = '<p><a href="page:x"><b><i>abcd</i></b></a></p>';
  const { root } = parseRichHtml(source, policy);
  for (const selection of [
    { anchor: 1, focus: 3 },
    { anchor: 3, focus: 1 },
  ]) {
    const fragment = cloneRichInlineContext(root, richSelectionPoints(root, selection));
    expect(admitRichHtmlTree(fragment, policy).html).toBe('<a href="page:x"><b><i>bc</i></b></a>');
  }
  expect(admitRichHtmlTree(root, policy).html).toBe(source);
  expect(
    admitRichHtmlTree(
      cloneRichInlineContext(root, richSelectionPoints(root, { anchor: 1, focus: 1 })),
      policy,
    ).html,
  ).toBe("");
});
test("inline clipboard context stops at table cells and includes each wrapper once", () => {
  const { root } = parseRichHtml(
    '<table><tr><td><a href="page:x"><b>ab</b><i>cd</i></a></td></tr></table>',
    policy,
  );
  const fragment = cloneRichInlineContext(root, richSelectionPoints(root, { anchor: 1, focus: 3 }));
  expect(admitRichHtmlTree(fragment, policy).html).toBe('<a href="page:x"><b>b</b><i>c</i></a>');
});
