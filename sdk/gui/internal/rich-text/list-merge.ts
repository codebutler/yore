import { requiredValue } from "../invariant.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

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
    while (aliases.has(node))
      node = requiredValue(aliases.get(node), "list-merge.ts: expected aliases.get(node)");
    return node;
  };
  let merged = false;
  const hasMerged = () => merged;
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
        selected = covered(node.childNodes[index]);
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
        merged = true;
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
            node.nodeType === 3 || node.nodeType === 8 ? point.offset : positions[point.offset],
        };
    });
    return result;
  };
  const root = visit(original.root);
  if (!hasMerged()) return state;
  const treeSelection = {
    anchor: richTreePoint(root, latest(mapped[0].node), mapped[0].offset),
    focus: richTreePoint(root, latest(mapped[1].node), mapped[1].offset),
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
