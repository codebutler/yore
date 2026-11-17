import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Coalesce fully selected adjacent lists without discarding container metadata.
 * Authored styles/numbering and distinct IDs keep their own list boundaries. */
export function mergeRichLists(
  state: RichDocumentState,
  kind: "UL" | "OL",
  options: RichDocumentOptions,
): RichDocumentState {
  const original = state.current,
    map = buildOffsetMap(original.root, options.offsets);
  const selection =
    original.treeSelection ??
    richSelectionPoints(original.root, original.selection, options.offsets);
  const points = [selection.anchor, selection.focus].map((point) => ({
    node: resolveRichTreePoint(original.root, point),
    offset: point.offset,
  }));
  const mapped = points.map((point) => ({ ...point }));
  const from = Math.min(original.selection.anchor, original.selection.focus),
    to = Math.max(original.selection.anchor, original.selection.focus);
  const covered = (node: RichHtmlNode) => {
    const span = map.spanOf(node);
    return (
      !!span &&
      span.start >= from &&
      span.start + map.text.slice(span.start, span.end).replace(/\n+$/, "").length <= to
    );
  };
  const plain = (node: RichHtmlNode) => Object.keys(node.attributes).every((key) => key === "id");
  const aliases = new Map<RichHtmlNode, RichHtmlNode>();
  const latest = (node: RichHtmlNode) => {
    for (;;) {
      const alias = aliases.get(node);
      if (!alias) return node;
      node = alias;
    }
  };
  let mergedCount = 0;
  const visit = (node: RichHtmlNode): RichHtmlNode => {
    if (options.offsets?.isEmbed?.(node)) return node;
    const children = node.childNodes.map(visit),
      output: RichHtmlNode[] = [];
    const boundaries = new Map<number, { node: RichHtmlNode; offset: number }>();
    const positions: number[] = [];
    let previousCovered = false;
    children.forEach((child, index) => {
      positions[index] = output.length;
      const previous = output.at(-1),
        selected = covered(requiredAt(node.childNodes, index, "Rich list child"));
      if (
        previous?.tagName === kind &&
        child.tagName === kind &&
        previousCovered &&
        selected &&
        plain(previous) &&
        plain(child) &&
        !(previous.attributes.id && child.attributes.id)
      ) {
        const offset = previous.childNodes.length;
        const joined = {
          ...previous,
          attributes: { ...previous.attributes, ...child.attributes },
          childNodes: [...previous.childNodes, ...child.childNodes],
        };
        output[output.length - 1] = joined;
        aliases.set(previous, joined);
        aliases.set(child, joined);
        boundaries.set(index, { node: joined, offset });
        mapped.forEach((point) => {
          if (point.node === previous) point.node = joined;
          else if (point.node === child) {
            point.node = joined;
            point.offset += offset;
          }
        });
        mergedCount += 1;
      } else output.push(child);
      previousCovered = selected;
    });
    positions[children.length] = output.length;
    const result =
      output.length === node.childNodes.length &&
      output.every((child, i) => child === node.childNodes[i])
        ? node
        : { ...node, childNodes: output };
    points.forEach((point, index) => {
      if (point.node === node)
        mapped[index] = boundaries.get(point.offset) ?? {
          node: result,
          offset:
            node.nodeType === 3 || node.nodeType === 8
              ? point.offset
              : requiredAt(positions, point.offset, "Rich list boundary"),
        };
    });
    return result;
  };
  const root = visit(original.root);
  if (mergedCount === 0) return state;
  const treeSelection = {
    anchor: richTreePoint(
      root,
      latest(requiredAt(mapped, 0, "Mapped selection").node),
      requiredAt(mapped, 0, "Mapped selection").offset,
    ),
    focus: richTreePoint(
      root,
      latest(requiredAt(mapped, 1, "Mapped selection").node),
      requiredAt(mapped, 1, "Mapped selection").offset,
    ),
  };
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: kind === "UL" ? "Bulleted list" : "Numbered list",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: original.root.childNodes.length,
          children: root.childNodes,
        },
      ],
      selection: richSelectionOffsets(root, treeSelection, options.offsets),
      treeSelection,
    },
    options,
  );
}
