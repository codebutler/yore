// What Tab means in a rich document, for every host alike: in a list item it
// indents (Shift+Tab outdents) the item, and in a table cell it moves to the
// next (previous) cell, selecting its content as word processors do. Anywhere
// else Tab is left to focus traversal. The innermost of the two wins: a list
// inside a cell indents, a table inside a list item moves between cells.

import { itemAt } from "../../std/array.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";

export type RichTabTarget =
  | { readonly kind: "list" }
  | { readonly kind: "cell"; readonly selection: RichTextTreeSelection };

const html = "http://www.w3.org/1999/xhtml";
const cellTags = new Set(["TD", "TH"]);

function ancestors(root: RichTextTreeNode, point: RichTextTreePoint) {
  const chain: { node: RichTextTreeNode; path: readonly number[] }[] = [{ node: root, path: [] }];
  let node = root;
  for (let depth = 0; depth < point.path.length; depth++) {
    const index = point.path[depth];
    if (index === undefined) throw new RangeError("Rich tab point has an incomplete path");
    const child = node.childNodes[index];
    if (!child) throw new RangeError("Rich tab point is outside the document");
    node = child;
    chain.push({ node, path: point.path.slice(0, depth + 1) });
  }
  return chain;
}

/** The cells of a table in reading order (rows across row groups). */
function cells(table: RichTextTreeNode, path: readonly number[]) {
  const out: { node: RichTextTreeNode; path: readonly number[] }[] = [];
  const row = (node: RichTextTreeNode, at: readonly number[]) => {
    node.childNodes.forEach((cell, index) => {
      if (cell.namespace === html && cellTags.has(cell.tagName ?? ""))
        out.push({ node: cell, path: [...at, index] });
    });
  };
  table.childNodes.forEach((child, index) => {
    if (child.tagName === "TR") row(child, [...path, index]);
    else if (["THEAD", "TBODY", "TFOOT"].includes(child.tagName ?? ""))
      child.childNodes.forEach((grand, inner) => {
        if (grand.tagName === "TR") row(grand, [...path, index, inner]);
      });
  });
  return out;
}

/** What Tab (`backward`: Shift+Tab) does at a selection's focus, or null when
 * it is not the document's. A cell move past the table's first or last cell
 * is null too: Tab then leaves the editor. */
export function richTabTarget(
  root: RichTextTreeNode,
  selection: RichTextTreeSelection,
  backward: boolean,
): RichTabTarget | null {
  const chain = ancestors(root, selection.focus);
  for (let index = chain.length - 1; index >= 0; index--) {
    const ancestor = chain[index];
    if (!ancestor) continue;
    const { node } = ancestor;
    if (node.namespace !== html) continue;
    if (node.tagName === "LI") return { kind: "list" };
    if (!cellTags.has(node.tagName ?? "")) continue;
    const table = chain
      .slice(0, index)
      .reverse()
      .find((item) => item.node.tagName === "TABLE");
    if (!table) return null;
    const all = cells(table.node, table.path);
    const at = all.findIndex((cell) => cell.node === node);
    const next = itemAt(all, at + (backward ? -1 : 1));
    if (!next) return null;
    return {
      kind: "cell",
      selection: {
        anchor: { path: next.path, offset: 0 },
        focus: { path: next.path, offset: next.node.childNodes.length },
      },
    };
  }
  return null;
}
