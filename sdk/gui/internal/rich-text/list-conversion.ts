import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "./html.ts";

const integer = (value: string | undefined): number | undefined => {
  const match = value?.match(/^[\t\n\f\r ]*([+-]?\d+)/);
  if (!match) return undefined;
  const result = Number(match[1]);
  if (!Number.isSafeInteger(result))
    throw new Error("Rich list numbering exceeds supported integer precision");
  return result;
};

/** Split selected items into converted lists. Untouched ordered fragments keep
 * their original ordinals, including reversed lists and LI value resets. */
export function convertRichLists(
  state: RichDocumentState,
  targets: ReadonlyMap<RichHtmlNode, ReadonlySet<number>>,
  kind: "UL" | "OL" | null,
  options: RichDocumentOptions,
): RichDocumentState {
  const selection =
    state.current.treeSelection ??
    richSelectionPoints(state.current.root, state.current.selection, options.offsets);
  const points = [selection.anchor, selection.focus].map((point) => ({
    node: resolveRichTreePoint(state.current.root, point) as RichHtmlNode,
    offset: point.offset,
  }));
  const mapped = points.map((point) => ({ ...point }));
  const visit = (node: RichHtmlNode): RichHtmlNode[] => {
    if (options.offsets?.isEmbed?.(node)) return [node];
    const chunks = node.childNodes.map(visit);
    const selected = targets.get(node);
    if (selected) {
      const ordinals = new Map<number, number>();
      if (
        node.tagName === "OL" &&
        node.childNodes.some((child, i) => child.tagName === "LI" && !selected.has(i))
      ) {
        const reversed = Object.hasOwn(node.attributes, "reversed");
        let ordinal =
          integer(node.attributes.start) ??
          (reversed ? node.childNodes.filter((child) => child.tagName === "LI").length : 1);
        node.childNodes.forEach((child, i) => {
          if (child.tagName !== "LI") return;
          ordinal = integer(child.attributes.value) ?? ordinal;
          if (!Number.isSafeInteger(ordinal))
            throw new Error("Rich list numbering exceeds supported integer precision");
          ordinals.set(i, ordinal);
          ordinal += reversed ? -1 : 1;
        });
      }
      const groups: { selected: boolean; from: number; to: number }[] = [];
      node.childNodes.forEach((child, i) => {
        const active =
          child.tagName === "LI"
            ? selected.has(i)
            : (groups.at(-1)?.selected ??
              selected.has(node.childNodes.findIndex((child) => child.tagName === "LI")));
        const last = groups.at(-1);
        if (last?.selected === active) last.to = i + 1;
        else groups.push({ selected: active, from: i, to: i + 1 });
      });
      return groups.map((group, part) => {
        const attributes = { ...node.attributes };
        if (part) delete attributes.id;
        if (group.selected) {
          delete attributes.start;
          delete attributes.reversed;
          delete attributes.type;
        } else if (node.tagName === "OL" && groups.length > 1) {
          const first = [...ordinals.keys()].find((i) => i >= group.from && i < group.to);
          if (first !== undefined) attributes.start = String(ordinals.get(first));
        }
        const result = {
          ...node,
          tagName: group.selected ? (kind ?? "DIV") : node.tagName,
          attributes,
          childNodes: chunks
            .slice(group.from, group.to)
            .flat()
            .map((child) => {
              if (!group.selected || kind !== null || child.tagName !== "LI") return child;
              const attributes = { ...child.attributes };
              delete attributes.value;
              delete attributes.type;
              const paragraph = { ...child, tagName: "DIV", attributes };
              mapped.forEach((point, i) => {
                if (point.node === child) mapped[i] = { ...point, node: paragraph };
              });
              return paragraph;
            }),
        };
        points.forEach((point, i) => {
          if (point.node === node && point.offset >= group.from && point.offset <= group.to)
            mapped[i] = {
              node: result,
              offset: chunks
                .slice(group.from, point.offset)
                .reduce((sum, nodes) => sum + nodes.length, 0),
            };
        });
        return result;
      });
    }
    const children = chunks.flat();
    const result =
      children.length === node.childNodes.length &&
      children.every((child, i) => child === node.childNodes[i])
        ? node
        : { ...node, childNodes: children };
    points.forEach((point, i) => {
      if (point.node === node)
        mapped[i] = {
          node: result,
          offset:
            node.nodeType === 3 || node.nodeType === 8
              ? point.offset
              : chunks.slice(0, point.offset).reduce((sum, nodes) => sum + nodes.length, 0),
        };
    });
    return [result];
  };
  const root = visit(state.current.root)[0];
  const treeSelection = {
    anchor: richTreePoint(root, mapped[0].node, mapped[0].offset),
    focus: richTreePoint(root, mapped[1].node, mapped[1].offset),
  };
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: kind === null ? "Remove list" : kind === "UL" ? "Bulleted list" : "Numbered list",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: root.childNodes,
        },
      ],
      selection: richSelectionOffsets(root, treeSelection, options.offsets),
      treeSelection,
    },
    options,
  );
}
