export type { RichSelectionFragment } from "../../../platform/renderer/rich-editing-contract.ts";
import { BLOCK_TAGS, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichTextTreeSelection } from "../../../platform/renderer/rich-text-contract.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Range.cloneContents over the admitted tree. This is a clipboard fragment,
 * not a document reparse: partial table/link/formatting ancestors stay intact. */
export function cloneRichSelection(
  root: RichHtmlNode,
  selection: RichTextTreeSelection,
): RichHtmlNode {
  const anchor = resolveRichTreePoint(root, selection.anchor);
  const focus = resolveRichTreePoint(root, selection.focus);
  const order = new Map<RichHtmlNode, { before: number; after: number; points: number[] }>();
  let cursor = 0;
  const index = (node: RichHtmlNode, before: number): void => {
    const points = [++cursor];
    if (node.nodeType === 3 || node.nodeType === 8) cursor += (node.data ?? "").length;
    else
      for (const child of node.childNodes) {
        index(child, cursor);
        points.push(cursor);
      }
    order.set(node, { before, after: ++cursor, points });
  };
  index(root, 0);
  const rank = (node: RichHtmlNode, offset: number) => {
    const span = order.get(node);
    if (!span) throw new Error("Rich clipboard node has no document order");
    return node.nodeType === 3 || node.nodeType === 8
      ? requiredAt(span.points, 0, "Text boundary") + offset
      : requiredAt(span.points, offset, "Element boundary");
  };
  const a = rank(anchor, selection.anchor.offset),
    f = rank(focus, selection.focus.offset);
  const from = Math.min(a, f),
    to = Math.max(a, f);
  const fragment = (childNodes: readonly RichHtmlNode[]): RichHtmlNode => ({
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes,
  });
  if (from === to) return fragment([]);
  let common = root;
  for (
    let depth = 0;
    depth < Math.min(selection.anchor.path.length, selection.focus.path.length);
    depth++
  ) {
    if (selection.anchor.path[depth] !== selection.focus.path[depth]) break;
    common = requiredAt(
      common.childNodes,
      requiredAt(selection.anchor.path, depth, "Selection path"),
      "Rich tree child",
    );
  }
  const clone = (node: RichHtmlNode): RichHtmlNode | null => {
    const span = order.get(node);
    if (!span) throw new Error("Rich clipboard node has no document order");
    if (span.after <= from || span.before >= to) return null;
    if (node.nodeType === 3 || node.nodeType === 8) {
      const text = node.data ?? "";
      return {
        ...node,
        data: text.slice(
          Math.max(0, from - requiredAt(span.points, 0, "Text boundary")),
          Math.min(text.length, to - requiredAt(span.points, 0, "Text boundary")),
        ),
        childNodes: [],
      };
    }
    return {
      ...node,
      childNodes: node.childNodes.flatMap((child) => {
        const value = clone(child);
        return value ? [value] : [];
      }),
    };
  };
  if (common.nodeType === 3 || common.nodeType === 8) {
    const content = clone(common);
    return fragment(content ? [content] : []);
  }
  return fragment(
    common.childNodes.flatMap((child) => {
      const value = clone(child);
      return value ? [value] : [];
    }),
  );
}

/** Retain inline context excluded by cloneContents' common ancestor. Block
 * containers are not pulled into a cell-local or paragraph-local copy. Styles
 * inherited from those blocks need separate clipboard style materialization. */
export function cloneRichInlineContext(
  root: RichHtmlNode,
  selection: RichTextTreeSelection,
  options: OffsetMapOpts = {},
): RichHtmlNode {
  const fragment = cloneRichSelection(root, selection);
  if (!fragment.childNodes.length) return fragment;
  const ancestors: RichHtmlNode[] = [];
  let node = root;
  for (
    let depth = 0;
    depth < Math.min(selection.anchor.path.length, selection.focus.path.length);
    depth++
  ) {
    if (selection.anchor.path[depth] !== selection.focus.path[depth]) break;
    node = requiredAt(
      node.childNodes,
      requiredAt(selection.anchor.path, depth, "Selection path"),
      "Rich tree child",
    );
    ancestors.push(node);
  }
  if (ancestors.some((ancestor) => options.isEmbed?.(ancestor)))
    throw new Error("Rich clipboard selection is inside atomic content");
  let children = fragment.childNodes;
  const isBlock = options.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag));
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const ancestor = requiredAt(ancestors, index, "Rich clipboard ancestor");
    if (ancestor.nodeType !== 1) continue;
    if (isBlock(ancestor.tagName ?? "")) break;
    children = [{ ...ancestor, childNodes: children }];
  }
  return { ...fragment, childNodes: children };
}
