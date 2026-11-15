import { requiredValue } from "../invariant.ts";
import {
  richDecorationSegmentAttributes,
  richOwnDecoration,
  removeRichOwnDecoration,
} from "../../../platform/renderer/rich-text-decoration.ts";
import {
  initialRichFontEmphasis,
  resolveRichElementFontEmphasis,
  richFontMarkActive,
  richTypingFontAttributes,
  type RichFontEmphasis,
} from "../../../platform/renderer/rich-text-style.ts";
import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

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

/** Set an inline mark over text leaves. Underline/strike additionally recognize
 * decorations introduced by resolved inline CSS. Font emphasis is enforced by
 * its separate resolver; stylesheet-derived formatting remains unresolved. */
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
  const semanticMatch = (node: RichHtmlNode) =>
    node.namespace === htmlNamespace && tags[mark].includes(node.tagName ?? "");
  const matches = (node: RichHtmlNode): boolean => {
    if (node.namespace !== htmlNamespace) return false;
    if (mark !== "underline" && mark !== "strikeThrough") return semanticMatch(node);
    const own = richOwnDecoration(node.tagName ?? "", node.attributes);
    if (!own && !enabled) throw new Error("Rich decoration removal requires resolved inline CSS");
    return own?.lines.includes(mark === "underline" ? "underline" : "line-through") ?? false;
  };
  const overlaps = (node: RichHtmlNode) => {
    const span = map.spanOf(node);
    return !!span && span.start < to && span.end > from;
  };
  const atomic = (node: RichHtmlNode) => node.nodeType === 1 && !!options.isEmbed?.(node);
  const textPieces = (node: RichHtmlNode): Piece[] => {
    const text = node.data ?? "",
      span = requiredValue(map.spanOf(node), "marks.ts: expected map.spanOf(node)");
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
    const attributes =
      mark === "underline" || mark === "strikeThrough"
        ? removeRichOwnDecoration(node.tagName ?? "", node.attributes, mark)
        : node.attributes;
    if (semanticMatch(node) && !Object.keys(attributes).length) return children;
    // CSS carriers retain their tag/link identity; only semantic mark tags unwrap.
    return [
      {
        ...node,
        tagName: semanticMatch(node) ? "SPAN" : node.tagName,
        attributes,
        childNodes: children,
      },
    ];
  };
  const remove = (node: RichHtmlNode): readonly RichHtmlNode[] => {
    if (!overlaps(node) || atomic(node)) return [node];
    if (matches(node)) {
      const block = (options.isBlock ?? ((tag) => BLOCK_TAGS.has(tag)))(node.tagName ?? "");
      if (block && (mark === "underline" || mark === "strikeThrough")) {
        // A block must keep its identity and geometry. Remove its propagated
        // line, then restore that line only on unselected inline segments.
        const pieces = node.childNodes.flatMap(partition);
        if (!pieces.some((piece) => piece.selected)) return [node];
        if (pieces.some((piece) => !piece.selected)) {
          if (
            pieces.some((piece) =>
              (options.isBlock ?? ((tag) => BLOCK_TAGS.has(tag)))(piece.node.tagName ?? ""),
            )
          )
            throw new Error("Nested block decoration redistribution is not implemented");
          const attributes = removeRichOwnDecoration(node.tagName ?? "", node.attributes, mark);
          const paint = richDecorationSegmentAttributes(node.attributes, mark);
          const childNodes: RichHtmlNode[] = [];
          let unselected: RichHtmlNode[] = [];
          const flush = () => {
            if (unselected.length)
              childNodes.push({
                nodeType: 1,
                namespace: htmlNamespace,
                tagName: "SPAN",
                attributes: paint,
                childNodes: unselected,
              });
            unselected = [];
          };
          for (const piece of pieces) {
            if (piece.selected) {
              flush();
              childNodes.push(...strip(piece.node));
            } else unselected.push(piece.node);
          }
          flush();
          return [{ ...node, attributes, childNodes }];
        }
      }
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
  if (!enabled) return remove(root)[0] ?? root;
  // Subscript and superscript are mutually exclusive semantic marks.
  if (mark === "subscript" || mark === "superscript") {
    const opposite = mark === "subscript" ? "superscript" : "subscript";
    const cleaned = setRichInlineMark(root, range, opposite, false, options);
    if (cleaned !== root) return setRichInlineMark(cleaned, range, mark, true, options);
  }
  const add = (
    node: RichHtmlNode,
    active: boolean,
    parent: RichFontEmphasis,
  ): readonly RichHtmlNode[] => {
    if (!overlaps(node) || atomic(node)) return [node];
    if (node.nodeType === 3) {
      if (
        active ||
        ((mark === "bold" || mark === "italic") && richFontMarkActive(parent, mark) === true)
      )
        return [node];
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
    const font = resolveRichElementFontEmphasis(parent, node);
    const childNodes = node.childNodes.flatMap((child) =>
      add(child, active || matches(node), font),
    );
    return childNodes.every((child, i) => child === node.childNodes[i]) &&
      childNodes.length === node.childNodes.length
      ? [node]
      : [{ ...node, childNodes }];
  };
  return add(root, false, initialRichFontEmphasis)[0] ?? root;
}

/** Enforce effective font emphasis after semantic mark editing. CSS inheritance
 * may keep a removed B bold, or a nested normal span may defeat an existing B.
 * Only mismatching selected leaves need explicit overrides; links, authored
 * styles, IDs and unselected text remain in place. */
export function enforceRichFontMark(
  root: RichHtmlNode,
  range: { readonly from: number; readonly to: number },
  mark: "bold" | "italic",
  enabled: boolean,
  options: OffsetMapOpts = {},
): RichHtmlNode {
  const map = buildOffsetMap(root, options);
  const from = Math.min(range.from, range.to),
    to = Math.max(range.from, range.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > map.length)
    throw new Error("Rich formatting range is outside document offsets");
  if (from === to) return root;
  const visit = (node: RichHtmlNode, parent: RichFontEmphasis): readonly RichHtmlNode[] => {
    if (options.isEmbed?.(node)) return [node];
    if (node.nodeType === 3) {
      const span = map.spanOf(node);
      if (
        !span ||
        span.end <= from ||
        span.start >= to ||
        richFontMarkActive(parent, mark) === enabled
      )
        return [node];
      const text = node.data ?? "";
      const a = Math.max(0, from - span.start),
        b = Math.min(text.length, to - span.start);
      return [
        ...(a ? [{ ...node, data: text.slice(0, a) }] : []),
        {
          nodeType: 1,
          namespace: htmlNamespace,
          tagName: "SPAN",
          attributes: richTypingFontAttributes({ [mark]: enabled }),
          childNodes: [{ ...node, data: text.slice(a, b) }],
        },
        ...(b < text.length ? [{ ...node, data: text.slice(b) }] : []),
      ];
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return [node];
    const state = resolveRichElementFontEmphasis(parent, node);
    const childNodes = node.childNodes.flatMap((child) => visit(child, state));
    return childNodes.length === node.childNodes.length &&
      childNodes.every((child, i) => child === node.childNodes[i])
      ? [node]
      : [{ ...node, childNodes }];
  };
  return visit(root, initialRichFontEmphasis)[0] ?? root;
}
