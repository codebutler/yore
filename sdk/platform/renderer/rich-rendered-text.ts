// Renderer-neutral reads of a presented rich document's text, for hosts that
// have no DOM to ask. `renderedText` is what `innerText` reports and
// `rangeText` what a DOM Range's `toString()` reports; Page's word count and
// awareness payload are computed from them, so both must match the browser.

import { richBlockFlow } from "./rich-block-flow.ts";
import { compareRichTreePoints } from "./rich-document-source.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";
import { RichTextWhitespace } from "./rich-text-whitespace.ts";
import { resolveRichTreePoint } from "./rich-text-selection.ts";

const SVG = "http://www.w3.org/2000/svg";
function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}
const textOf = (node: RichTextTreeNode): string =>
  node.nodeType === 3 ? (node.data ?? "") : node.childNodes.map(textOf).join("");

/** The rendered text of a document, as `innerText` reads it (the HTML
 * standard's algorithm): collapsed white space (kept inside PRE), a line break
 * per BR, a required line-break count around every block (2 around a P, 1
 * around any other block-level box, none around table cells and rows — runs of
 * counts collapse to their largest, and leading and trailing ones are
 * dropped), a tab after every table cell but the last in its row and a line
 * break after every table row but the last. */
export function richRenderedText(
  root: RichTextTreeNode,
  isEmbed: (node: RichTextTreeNode) => boolean,
): string {
  const items: (string | number)[] = [];
  const nextElement = (parent: RichTextTreeNode, index: number, tags: readonly string[]) =>
    parent.childNodes.slice(index + 1).some((node) => tags.includes(node.tagName ?? ""));
  // Whether a row is followed by another row of its table, in any row group.
  const rowsAfter = (path: readonly number[]): boolean => {
    const chain: RichTextTreeNode[] = [root];
    for (const index of path)
      chain.push(
        requiredAt(
          requiredAt(chain, chain.length - 1, "Rich tree ancestor").childNodes,
          index,
          "Rich tree child",
        ),
      );
    const row = requiredAt(chain, chain.length - 1, "Rich tree row");
    const table = [...chain].reverse().find((node) => node.tagName === "TABLE");
    if (!table) return false;
    const rows = table.childNodes.flatMap((child) =>
      child.tagName === "TR"
        ? [child]
        : ["THEAD", "TBODY", "TFOOT"].includes(child.tagName ?? "")
          ? child.childNodes.filter((node) => node.tagName === "TR")
          : [],
    );
    return rows.length > 0 && requiredAt(rows, rows.length - 1, "Rich table row") !== row;
  };
  // An embed's own text, as Chromium's innerText reads embedded art: an image
  // has none, and each SVG `text` element is a block of its text.
  const embedItems = (node: RichTextTreeNode): (string | number)[] => {
    const out: (string | number)[] = [];
    const walk = (item: RichTextTreeNode) => {
      if (item.nodeType !== 1) return;
      if (item.namespace === SVG && item.tagName === "text") {
        out.push(1, textOf(item), 1);
        return;
      }
      item.childNodes.forEach(walk);
    };
    walk(node);
    return out;
  };
  const visit = (flow: ReturnType<typeof richBlockFlow>, pre: boolean): void => {
    if (flow.kind === "paragraph") {
      const whitespace = new RichTextWhitespace(
        flow.source.text,
        pre ? "pre-wrap" : "normal",
        flow.source.hardBreaks,
      );
      // The embeds in this paragraph, where each sits in the collapsed text.
      const container = resolveRichTreePoint(root, { path: flow.path, offset: 0 });
      const embeds: { at: number; node: RichTextTreeNode }[] = [];
      const find = (node: RichTextTreeNode, path: readonly number[]) => {
        if (isEmbed(node)) {
          // The point in its parent just before it.
          const before = {
            path: path.slice(0, -1),
            offset: requiredAt(path, path.length - 1, "Embed path"),
          };
          embeds.push({ at: whitespace.toDisplay(flow.source.offset(before)), node });
          return;
        }
        node.childNodes.forEach((child, index) => {
          find(child, [...path, index]);
        });
      };
      for (let index = flow.from; index < flow.to; index++)
        find(requiredAt(container.childNodes, index, "Paragraph child"), [...flow.path, index]);
      let from = 0;
      for (const { at, node } of embeds) {
        items.push(whitespace.text.slice(from, at), ...embedItems(node));
        from = at + 1;
      }
      items.push(whitespace.text.slice(from));
      return;
    }
    const tag = flow.node.tagName ?? "";
    const cell = tag === "TD" || tag === "TH";
    const tableInternal = cell || ["TR", "TBODY", "THEAD", "TFOOT", "COLGROUP"].includes(tag);
    const required = flow.node.nodeType === 11 || tableInternal ? 0 : tag === "P" ? 2 : 1;
    if (required) items.push(required);
    flow.children.forEach((child) => {
      visit(child, pre || tag === "PRE");
    });
    if (required) items.push(required);
    const parentPath = flow.path.slice(0, -1);
    const index = flow.path.at(-1) ?? -1;
    if (cell) {
      const parent = resolveRichTreePoint(root, { path: parentPath, offset: 0 });
      if (nextElement(parent, index, ["TD", "TH"])) items.push("\t");
    } else if (tag === "TR" && rowsAfter(flow.path)) items.push("\n");
  };
  visit(richBlockFlow(root, isEmbed), false);
  const parts = items.filter((item) => item !== "");
  while (typeof parts[0] === "number") parts.shift();
  while (typeof parts[parts.length - 1] === "number") parts.pop();
  let text = "";
  let pending = 0;
  for (const item of parts) {
    if (typeof item === "number") pending = Math.max(pending, item);
    else {
      text += "\n".repeat(pending) + item;
      pending = 0;
    }
  }
  return text;
}

/** The text a DOM Range over the selection reports: the data of every text
 * node between its ends, in document order, with no separators. */
export function richRangeText(root: RichTextTreeNode, selection: RichTextTreeSelection): string {
  const forward = compareRichTreePoints(selection.anchor, selection.focus) <= 0;
  const start = forward ? selection.anchor : selection.focus;
  const end = forward ? selection.focus : selection.anchor;
  const pieces: string[] = [];
  const visit = (node: RichTextTreeNode, path: readonly number[]): void => {
    if (node.nodeType === 3) {
      const value = node.data ?? "";
      const from: RichTextTreePoint = { path, offset: 0 };
      const to: RichTextTreePoint = { path, offset: value.length };
      if (compareRichTreePoints(to, start) <= 0 || compareRichTreePoints(from, end) >= 0) return;
      const sameStart =
        start.path.length === path.length && start.path.every((v, i) => v === path[i]);
      const sameEnd = end.path.length === path.length && end.path.every((v, i) => v === path[i]);
      pieces.push(value.slice(sameStart ? start.offset : 0, sameEnd ? end.offset : value.length));
      return;
    }
    node.childNodes.forEach((child, index) => {
      visit(child, [...path, index]);
    });
  };
  visit(root, []);
  return pieces.join("");
}
