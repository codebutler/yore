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

/** The rendered text of a normal-white-space document, as `innerText` reads it:
 * collapsed white space, a line break per BR, and between blocks the largest
 * required line-break count of the boundaries crossed (2 around a P, 1 around
 * any other block). Leading and trailing breaks are dropped. Pre-formatted
 * blocks are outside this read: a host that admits them must extend it. */
export function richRenderedText(
  root: RichTextTreeNode,
  isEmbed: (node: RichTextTreeNode) => boolean,
): string {
  const parts: string[] = [];
  let pending = 0;
  const visit = (flow: ReturnType<typeof richBlockFlow>): void => {
    if (flow.kind === "block") {
      flow.children.forEach(visit);
      return;
    }
    const container = resolveRichTreePoint(root, { path: flow.path, offset: 0 });
    if (container.tagName === "PRE")
      throw new Error("Rendered text of pre-formatted blocks is not implemented");
    const breaks = container.tagName === "P" ? 2 : 1;
    const text = new RichTextWhitespace(flow.source.text, "normal", flow.source.hardBreaks).text;
    pending = Math.max(pending, breaks);
    if (!text) return;
    if (parts.length) parts.push("\n".repeat(pending));
    parts.push(text);
    pending = breaks;
  };
  visit(richBlockFlow(root, isEmbed));
  return parts.join("");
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
    node.childNodes.forEach((child, index) => visit(child, [...path, index]));
  };
  visit(root, []);
  return pieces.join("");
}
