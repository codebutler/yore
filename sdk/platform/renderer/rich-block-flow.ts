import { BLOCK_TAGS } from "../text-offsets.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { RichParagraphSource } from "./rich-paragraph-source.ts";

// Row groups do not contribute extra newline bytes in the editing offset map,
// but their layout identity must survive structural decomposition.
const flowBlocks = new Set([...BLOCK_TAGS, "TBODY", "THEAD", "TFOOT", "COLGROUP", "CAPTION"]);

export type RichBlockFlow =
  | {
      readonly kind: "block";
      readonly node: RichTextTreeNode;
      readonly path: readonly number[];
      readonly children: readonly RichBlockFlow[];
    }
  | {
      readonly kind: "paragraph";
      readonly path: readonly number[];
      readonly from: number;
      readonly to: number;
      readonly source: RichParagraphSource;
    };

/** Preserve block ancestry for later margin/list/table layout. Consecutive inline
 * children form anonymous paragraphs, retaining original worker tree positions.
 * This is structural decomposition, not permission to paint a block as ordinary
 * text: the native style/layout compiler must still admit its actual semantics. */
export function richBlockFlow(
  root: RichTextTreeNode,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichBlockFlow {
  const block = (node: RichTextTreeNode, path: readonly number[]): RichBlockFlow => {
    const children: RichBlockFlow[] = [];
    let start = 0;
    const paragraph = (end: number) => {
      if (end === start && node.childNodes.length) return;
      children.push({
        kind: "paragraph",
        path,
        from: start,
        to: end,
        source: new RichParagraphSource(root, path, isEmbed, { from: start, to: end }),
      });
    };
    node.childNodes.forEach((child, index) => {
      if (
        !isEmbed(child) &&
        child.nodeType === 1 &&
        child.namespace === "http://www.w3.org/1999/xhtml" &&
        flowBlocks.has(child.tagName ?? "")
      ) {
        paragraph(index);
        children.push(block(child, Object.freeze([...path, index])));
        start = index + 1;
      }
    });
    paragraph(node.childNodes.length);
    return Object.freeze({ kind: "block", node, path, children: Object.freeze(children) });
  };
  if (root.nodeType !== 11) throw new Error("Rich block flow requires the admitted fragment root");
  return block(root, Object.freeze([]));
}
