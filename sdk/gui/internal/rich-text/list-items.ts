import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { normalizeRichParagraphs } from "./paragraph-normalization.ts";
import { selectedRichParagraphs } from "./block-format.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

export function editRichListItems(
  state: RichDocumentState,
  options: RichDocumentOptions,
  label: string,
  transform: (context: {
    root: RichHtmlNode;
    selected: ReadonlySet<RichHtmlNode>;
    parents: ReadonlyMap<RichHtmlNode, RichHtmlNode>;
    currentNode: (node: RichHtmlNode) => RichHtmlNode;
    replaceChildren: (node: RichHtmlNode, children: readonly RichHtmlNode[]) => RichHtmlNode;
  }) => RichHtmlNode,
): RichDocumentState {
  const original = state.current;
  const selection =
    original.treeSelection ??
    richSelectionPoints(original.root, original.selection, options.offsets);
  const normalized = normalizeRichParagraphs(
    original.root,
    selection,
    Math.min(original.selection.anchor, original.selection.focus),
    Math.max(original.selection.anchor, original.selection.focus),
    options.offsets,
  );
  const paragraphs = selectedRichParagraphs(
    {
      ...original,
      root: normalized.root,
      selection: richSelectionOffsets(normalized.root, normalized.selection, options.offsets),
      treeSelection: normalized.selection,
    },
    options.offsets,
  );
  const collect = (root: RichHtmlNode) => {
    const items: RichHtmlNode[] = [],
      parents = new Map<RichHtmlNode, RichHtmlNode>();
    const visit = (node: RichHtmlNode): void => {
      if (options.offsets?.isEmbed?.(node)) return;
      if (node.tagName === "LI") items.push(node);
      for (const child of node.childNodes) {
        parents.set(child, node);
        visit(child);
      }
    };
    visit(root);
    return { items, parents };
  };
  const source = collect(original.root),
    projected = collect(normalized.root);
  if (source.items.length !== projected.items.length)
    throw new Error("Rich list normalization changed item identity");
  const selected = new Set<RichHtmlNode>();
  for (const paragraph of paragraphs) {
    let item: RichHtmlNode | undefined = paragraph;
    while (item && item.tagName !== "LI") item = projected.parents.get(item);
    if (item) {
      const index = projected.items.indexOf(item);
      const sourceItem = source.items[index];
      if (!sourceItem) throw new Error("Rich list normalization lost item identity");
      selected.add(sourceItem);
    }
  }
  // An item already moves with its selected ancestor; do not indent it twice.
  for (const item of selected) {
    let parent = source.parents.get(item);
    while (parent) {
      if (selected.has(parent)) {
        selected.delete(item);
        break;
      }
      parent = source.parents.get(parent);
    }
  }
  const updates = new Map<RichHtmlNode, RichHtmlNode>();
  const latest = (node: RichHtmlNode): RichHtmlNode => {
    while (updates.has(node)) {
      const updated = updates.get(node);
      if (!updated) throw new Error("Rich list update map is inconsistent");
      node = updated;
    }
    return node;
  };
  const replaceChildren = (node: RichHtmlNode, children: readonly RichHtmlNode[]): RichHtmlNode => {
    if (
      children.length === node.childNodes.length &&
      children.every((child, i) => child === node.childNodes[i])
    )
      return node;
    const result = { ...node, childNodes: children };
    updates.set(node, result);
    return result;
  };
  const root = transform({
    root: original.root,
    selected,
    parents: source.parents,
    currentNode: latest,
    replaceChildren,
  });
  if (root === original.root) return state;
  const final = collect(root);
  const relocate = (point: typeof selection.anchor) => {
    const node: RichHtmlNode = resolveRichTreePoint(original.root, point);
    if (node.nodeType === 3 || node.nodeType === 8 || !node.childNodes.length)
      return richTreePoint(root, latest(node), point.offset);
    const after = point.offset === node.childNodes.length;
    const boundaryChild = node.childNodes[after ? point.offset - 1 : point.offset];
    if (!boundaryChild) throw new Error("Rich list selection boundary has no child");
    const child = latest(boundaryChild);
    const parent = final.parents.get(child);
    if (!parent) throw new Error("Rich list indentation lost its selection boundary");
    return richTreePoint(root, parent, parent.childNodes.indexOf(child) + (after ? 1 : 0));
  };
  const treeSelection = { anchor: relocate(selection.anchor), focus: relocate(selection.focus) };
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label,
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
