import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richTabTarget } from "./rich-tab-target.ts";

const root = (html: string) =>
  parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
  ).root;
const at = (path: number[], offset = 0) => ({ anchor: { path, offset }, focus: { path, offset } });

test("Tab indents in a list item and is the window's elsewhere", () => {
  const tree = root("<p>text</p><ul><li>item</li></ul>");
  expect(richTabTarget(tree, at([1, 0, 0], 2), false)).toEqual({ kind: "list" });
  expect(richTabTarget(tree, at([1, 0, 0], 2), true)).toEqual({ kind: "list" });
  expect(richTabTarget(tree, at([0, 0], 1), false)).toBeNull();
});

test("Tab moves through a table's cells in reading order, across row groups", () => {
  const tree = root(
    "<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>",
  );
  const next = richTabTarget(tree, at([0, 0, 0, 1, 0], 1), false);
  // From the second header cell to the first body cell, its content selected.
  expect(next).toEqual({
    kind: "cell",
    selection: {
      anchor: { path: [0, 1, 0, 0], offset: 0 },
      focus: { path: [0, 1, 0, 0], offset: 1 },
    },
  });
  expect(richTabTarget(tree, at([0, 1, 0, 0, 0]), true)).toEqual({
    kind: "cell",
    selection: {
      anchor: { path: [0, 0, 0, 1], offset: 0 },
      focus: { path: [0, 0, 0, 1], offset: 1 },
    },
  });
  // Past the last cell, and before the first, Tab leaves the editor.
  expect(richTabTarget(tree, at([0, 1, 0, 1, 0]), false)).toBeNull();
  expect(richTabTarget(tree, at([0, 0, 0, 0, 0]), true)).toBeNull();
});

test("the innermost of a list and a cell decides", () => {
  const listInCell = root(
    "<table><tbody><tr><td><ul><li>x</li></ul></td><td>y</td></tr></tbody></table>",
  );
  expect(richTabTarget(listInCell, at([0, 0, 0, 0, 0, 0, 0]), false)).toEqual({ kind: "list" });
  const cellInList = root(
    "<ul><li><table><tbody><tr><td>x</td><td>y</td></tr></tbody></table></li></ul>",
  );
  expect(richTabTarget(cellInList, at([0, 0, 0, 0, 0, 0, 0]), false)?.kind).toBe("cell");
});
