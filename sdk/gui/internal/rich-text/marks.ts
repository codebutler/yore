import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichHtmlNode } from "./html.ts";

export type RichInlineMark =
  | "bold"
  | "italic"
  | "underline"
  | "strikeThrough"
  | "subscript"
  | "superscript";
const tags: Readonly<Record<RichInlineMark, readonly string[]>> = {
  bold: ["B", "STRONG"],
  italic: ["I", "EM"],
  underline: ["U"],
  strikeThrough: ["S", "STRIKE"],
  subscript: ["SUB"],
  superscript: ["SUP"],
};
const htmlNamespace = "http://www.w3.org/1999/xhtml";
interface Piece {
  readonly node: RichHtmlNode;
  readonly selected: boolean;
}

/** Set a semantic HTML inline mark over text leaves. CSS-derived formatting and
 * collapsed-caret typing marks are separate inputs to the eventual command
 * resolver; this function does not pretend tag ancestry resolves either one. */
export function setRichInlineMark(
  root: RichHtmlNode,
  range: { readonly from: number; readonly to: number },
  mark: RichInlineMark,
  enabled: boolean,
  options: OffsetMapOpts = {},
): RichHtmlNode {
  const map = buildOffsetMap(root, options);
  const from = Math.min(range.from, range.to),
    to = Math.max(range.from, range.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > map.length)
    throw new Error("Rich formatting range is outside document offsets");
  if (from === to) return root;
  const matches = (node: RichHtmlNode) =>
    node.namespace === htmlNamespace && tags[mark].includes(node.tagName ?? "");
  const overlaps = (node: RichHtmlNode) => {
    const span = map.spanOf(node);
    return !!span && span.start < to && span.end > from;
  };
  const atomic = (node: RichHtmlNode) => node.nodeType === 1 && !!options.isEmbed?.(node);
  const textPieces = (node: RichHtmlNode): Piece[] => {
    const text = node.data ?? "",
      span = map.spanOf(node)!;
    const a = Math.max(0, Math.min(text.length, from - span.start));
    const b = Math.max(a, Math.min(text.length, to - span.start));
    return [
      { data: text.slice(0, a), selected: false },
      { data: text.slice(a, b), selected: true },
      { data: text.slice(b), selected: false },
    ]
      .filter((part) => part.data.length)
      .map((part) => ({ node: { ...node, data: part.data }, selected: part.selected }));
  };
  // Split only a mark being removed, carrying its nested links/formatting into
  // each segment. Blocks and atomic artwork are never split by inline styling.
  const partition = (node: RichHtmlNode): Piece[] => {
    if (!overlaps(node) || atomic(node) || (node.nodeType !== 1 && node.nodeType !== 3))
      return [{ node, selected: false }];
    if (node.nodeType === 3) return textPieces(node);
    const children = node.childNodes.flatMap(partition);
    if (!children.length || children.every((child) => !child.selected))
      return [{ node, selected: false }];
    if ((options.isBlock ?? ((tag) => BLOCK_TAGS.has(tag)))(node.tagName ?? "")) {
      if (children.every((child) => child.selected)) return [{ node, selected: true }];
      throw new Error("Partial inline mark removal around a block requires block normalization");
    }
    const groups: { selected: boolean; children: RichHtmlNode[] }[] = [];
    for (const child of children) {
      const last = groups.at(-1);
      if (last?.selected === child.selected) last.children.push(child.node);
      else groups.push({ selected: child.selected, children: [child.node] });
    }
    return groups.map((group, index) => {
      const attributes = { ...node.attributes };
      if (index) delete attributes.id; // A split must not duplicate an authored ID.
      return {
        selected: group.selected,
        node: { ...node, attributes, childNodes: group.children },
      };
    });
  };
  const strip = (node: RichHtmlNode): readonly RichHtmlNode[] => {
    if (atomic(node)) return [node];
    const children = node.childNodes.flatMap(strip);
    if (!matches(node)) return [{ ...node, childNodes: children }];
    if (!Object.keys(node.attributes).length) return children;
    // Keep authored attributes when a semantic wrapper is removed.
    return [{ ...node, tagName: "SPAN", childNodes: children }];
  };
  const remove = (node: RichHtmlNode): readonly RichHtmlNode[] => {
    if (!overlaps(node) || atomic(node)) return [node];
    if (matches(node)) {
      const pieces = partition(node);
      if (!pieces.some((piece) => piece.selected)) return [node];
      return pieces.flatMap((piece) => (piece.selected ? strip(piece.node) : [piece.node]));
    }
    const childNodes = node.childNodes.flatMap(remove);
    return childNodes.every((child, i) => child === node.childNodes[i]) &&
      childNodes.length === node.childNodes.length
      ? [node]
      : [{ ...node, childNodes }];
  };
  if (!enabled) return remove(root)[0];
  // Subscript and superscript are mutually exclusive semantic marks.
  if (mark === "subscript" || mark === "superscript") {
    const opposite = mark === "subscript" ? "superscript" : "subscript";
    const cleaned = setRichInlineMark(root, range, opposite, false, options);
    if (cleaned !== root) return setRichInlineMark(cleaned, range, mark, true, options);
  }
  const add = (node: RichHtmlNode, active: boolean): readonly RichHtmlNode[] => {
    if (!overlaps(node) || atomic(node)) return [node];
    if (node.nodeType === 3) {
      if (active) return [node];
      return textPieces(node).map((piece) =>
        piece.selected
          ? {
              nodeType: 1,
              namespace: htmlNamespace,
              tagName: tags[mark][0],
              attributes: {},
              childNodes: [piece.node],
            }
          : piece.node,
      );
    }
    const childNodes = node.childNodes.flatMap((child) => add(child, active || matches(node)));
    return childNodes.every((child, i) => child === node.childNodes[i]) &&
      childNodes.length === node.childNodes.length
      ? [node]
      : [{ ...node, childNodes }];
  };
  return add(root, false)[0];
}
