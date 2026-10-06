import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { selectedRichParagraphs } from "./block-format.ts";
import { normalizeRichParagraphs } from "./paragraph-normalization.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "./html.ts";

/** Group adjacent selected paragraphs, within each existing parent, into a
 * list. Keep paragraph identity and formatting inside its new list item. */
export function createRichList(
  state: RichDocumentState,
  kind: "UL" | "OL",
  options: RichDocumentOptions,
): RichDocumentState {
  if (kind !== "UL" && kind !== "OL") throw new Error("Unsupported rich list kind");
  const normalized = normalizeRichParagraphs(
    state.current.root,
    state.current.treeSelection ??
      richSelectionPoints(state.current.root, state.current.selection, options.offsets),
    Math.min(state.current.selection.anchor, state.current.selection.focus),
    Math.max(state.current.selection.anchor, state.current.selection.focus),
    options.offsets,
  );
  const selection = richSelectionOffsets(normalized.root, normalized.selection, options.offsets);
  const selected = selectedRichParagraphs(
    { ...state.current, root: normalized.root, selection, treeSelection: normalized.selection },
    options.offsets,
  );
  const parents = new Map<RichHtmlNode, RichHtmlNode>();
  const index = (node: RichHtmlNode): void => {
    if (options.offsets?.isEmbed?.(node)) return;
    for (const child of node.childNodes) {
      parents.set(child, node);
      index(child);
    }
  };
  index(normalized.root);
  const existing = [...selected].map((node) => {
    let parent = parents.get(node);
    while (parent) {
      if (parent.tagName === "UL" || parent.tagName === "OL") return parent;
      parent = parents.get(parent);
    }
    return undefined;
  });
  if (existing.every((list) => list?.tagName === kind)) return state;
  if (existing.some(Boolean))
    throw new Error("Changing or extending an existing rich list requires list conversion");
  const points = [normalized.selection.anchor, normalized.selection.focus].map((point) => ({
    node: resolveRichTreePoint(normalized.root, point) as RichHtmlNode,
    offset: point.offset,
  }));
  const mapped = points.map((point) => ({ ...point }));
  const element = (tagName: string, childNodes: readonly RichHtmlNode[]): RichHtmlNode => ({
    nodeType: 1,
    namespace: "http://www.w3.org/1999/xhtml",
    tagName,
    attributes: {},
    childNodes,
  });
  const visit = (node: RichHtmlNode): RichHtmlNode => {
    if (options.offsets?.isEmbed?.(node)) return node;
    const children = node.childNodes.map(visit),
      output: RichHtmlNode[] = [];
    const boundary = new Map<number, { node: RichHtmlNode; offset: number }>();
    const indices = new Map<number, number>();
    let i = 0;
    while (i < children.length) {
      indices.set(i, output.length);
      if (!selected.has(node.childNodes[i])) {
        output.push(children[i++]);
        continue;
      }
      const start = i;
      while (i < children.length && selected.has(node.childNodes[i])) i++;
      const list = element(
        kind,
        children.slice(start, i).map((child) => element("LI", [child])),
      );
      output.push(list);
      for (let offset = start; offset <= i; offset++)
        boundary.set(offset, { node: list, offset: offset - start });
    }
    indices.set(children.length, output.length);
    const result =
      output.length === node.childNodes.length &&
      output.every((child, i) => child === node.childNodes[i])
        ? node
        : { ...node, childNodes: output };
    points.forEach((point, i) => {
      if (point.node === node)
        mapped[i] = boundary.get(point.offset) ?? {
          node: result,
          offset:
            node.nodeType === 3 || node.nodeType === 8 ? point.offset : indices.get(point.offset)!,
        };
    });
    return result;
  };
  const root = visit(normalized.root);
  const treeSelection = {
    anchor: richTreePoint(root, mapped[0].node, mapped[0].offset),
    focus: richTreePoint(root, mapped[1].node, mapped[1].offset),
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
