// The content's node tree as plain data (`RichTextHtmlNode`, what
// `RichTextEditor.getNodes` returns), from the admitted tree a renderer
// presents. The DOM renderer reads the same shape off its live elements; this
// is the renderer-neutral source both can share. Pure: no DOM.

import type { RichTextHtmlNode, RichTextTreeNode } from "./rich-text-contract.ts";
import { richOuterHtml } from "./rich-text-html.ts";

const textOf = (node: RichTextTreeNode): string =>
  node.nodeType === 3
    ? (node.data ?? "")
    : node.nodeType === 1
      ? node.childNodes.map(textOf).join("")
      : "";

/** One node and its subtree, as `Node` reports it (`tagName` upper case for an
 *  HTML element, as authored for SVG; `nodeValue` null for an element). */
export function richHtmlNode(node: RichTextTreeNode): RichTextHtmlNode {
  const element = node.nodeType === 1;
  const childNodes = node.childNodes.map(richHtmlNode);
  return {
    nodeType: node.nodeType,
    nodeValue: element ? null : (node.data ?? ""),
    tagName: element ? (node.tagName ?? "") : "",
    textContent: textOf(node),
    childNodes,
    children: childNodes.filter((child) => child.nodeType === 1),
    attrs: element ? { ...node.attributes } : {},
    outerHTML: richOuterHtml(node),
  };
}

/** The content root's children, as `getNodes` returns them. */
export function richHtmlNodes(root: RichTextTreeNode): readonly RichTextHtmlNode[] {
  return root.childNodes.map(richHtmlNode);
}
