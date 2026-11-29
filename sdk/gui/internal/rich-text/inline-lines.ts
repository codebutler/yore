import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichTextTreeSelection } from "../../../platform/renderer/rich-text-contract.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { richTreePoint } from "./selection.ts";

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Lift BRs out of selected inline ancestry, keeping text nodes and remapping
 * element-boundary carets. An authored ID belongs only to the first piece. */
export function splitRichInlineLines(
  root: RichHtmlNode,
  selection: RichTextTreeSelection,
  from: number,
  to: number,
  options: OffsetMapOpts = {},
  targetTag?: string,
) {
  const points = [selection.anchor, selection.focus].map((point) => ({
    node: resolveRichTreePoint(root, point),
    offset: point.offset,
  }));
  const mapped = points.map((point) => ({ ...point }));
  const map = buildOffsetMap(root, options);
  const block = (node: RichHtmlNode) =>
    (options.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag)))(node.tagName ?? "");
  const contains = (node: RichHtmlNode, target: RichHtmlNode): boolean =>
    node === target || node.childNodes.some((child) => contains(child, target));
  const touches = (node: RichHtmlNode) => {
    const span = map.spanOf(node);
    return from === to
      ? points.some((point) => contains(node, point.node))
      : !!span && span.start < to && span.end > from;
  };
  const hasBreak = (node: RichHtmlNode): boolean =>
    !options.isEmbed?.(node) && (node.tagName === "BR" || node.childNodes.some(hasBreak));
  const split = (node: RichHtmlNode, paragraph = false): RichHtmlNode[] => {
    if (options.isEmbed?.(node) || node.nodeType !== 1 || node.tagName === "BR" || !hasBreak(node))
      return [node];
    if ((!paragraph && block(node)) || node.childNodes.some(block))
      throw new Error("Inline line splitting cannot cross block containers");
    const flattened: RichHtmlNode[] = [],
      boundaries = [0];
    for (const child of node.childNodes) {
      flattened.push(...split(child));
      boundaries.push(flattened.length);
    }
    const output: RichHtmlNode[] = [];
    let start = 0,
      part = 0;
    for (let end = 0; end <= flattened.length; end++) {
      if (end < flattened.length && requiredAt(flattened, end, "Inline node").tagName !== "BR")
        continue;
      const attributes = { ...node.attributes };
      if (part++) delete attributes.id;
      const childNodes = flattened.slice(start, end);
      // Empty paragraph pieces need a line box/caret target after reopening.
      if (paragraph && !childNodes.length)
        childNodes.push({
          nodeType: 1,
          namespace: "http://www.w3.org/1999/xhtml",
          tagName: "BR",
          attributes: {},
          childNodes: [],
        });
      const piece = { ...node, attributes, childNodes };
      output.push(piece);
      points.forEach((point, i) => {
        if (point.node !== node) return;
        const offset = requiredAt(boundaries, point.offset, "Inline boundary");
        if (offset >= start && offset <= end) mapped[i] = { node: piece, offset: offset - start };
      });
      if (end < flattened.length) {
        if (!paragraph) output.push(requiredAt(flattened, end, "Inline node"));
        else
          points.forEach((point, i) => {
            if (point.node === requiredAt(flattened, end, "Inline node"))
              mapped[i] = { node: piece, offset: piece.childNodes.length };
          });
      }
      start = end + 1;
    }
    return output;
  };
  const visit = (node: RichHtmlNode): RichHtmlNode => {
    if (options.isEmbed?.(node)) return node;
    const canSplit =
      node.nodeType === 11 ||
      (node.namespace === "http://www.w3.org/1999/xhtml" &&
        (["LI", "TD", "TH"].includes(node.tagName ?? "") ||
          // A DIV or BLOCKQUOTE of inline content is itself a paragraph.
          (["DIV", "BLOCKQUOTE"].includes(node.tagName ?? "") && node.childNodes.some(block))));
    const output: RichHtmlNode[] = [],
      boundaries = [0];
    for (const child of node.childNodes) {
      const next = visit(child);
      if (
        targetTag &&
        child.tagName !== targetTag &&
        child.namespace === "http://www.w3.org/1999/xhtml" &&
        ["P", "DIV", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"].includes(
          child.tagName ?? "",
        ) &&
        !child.childNodes.some(block) &&
        hasBreak(child) &&
        touches(child)
      ) {
        output.push(...split(next, true));
      } else if (
        canSplit &&
        !block(child) &&
        hasBreak(child) &&
        (touches(child) ||
          (from === to &&
            points.some(
              (point) =>
                point.node === node &&
                (node.childNodes[point.offset] === child ||
                  (point.offset === node.childNodes.length && child === node.childNodes.at(-1))),
            )))
      )
        output.push(...split(next));
      else output.push(next);
      boundaries.push(output.length);
    }
    const result =
      output.length === node.childNodes.length &&
      output.every((child, i) => child === node.childNodes[i])
        ? node
        : { ...node, childNodes: output };
    points.forEach((point, i) => {
      if (point.node === node)
        mapped[i] = {
          node: result,
          offset:
            node.nodeType === 3 || node.nodeType === 8
              ? point.offset
              : requiredAt(boundaries, point.offset, "Inline boundary"),
        };
    });
    return result;
  };
  const changed = visit(root);
  return {
    root: changed,
    selection: {
      anchor: richTreePoint(
        changed,
        requiredAt(mapped, 0, "Mapped selection").node,
        requiredAt(mapped, 0, "Mapped selection").offset,
      ),
      focus: richTreePoint(
        changed,
        requiredAt(mapped, 1, "Mapped selection").node,
        requiredAt(mapped, 1, "Mapped selection").offset,
      ),
    },
  };
}
