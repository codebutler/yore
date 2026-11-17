import { mergeRichLists } from "./list-merge.ts";
import { convertRichLists } from "./list-conversion.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { selectedRichParagraphs } from "./block-format.ts";
import { normalizeRichParagraphs } from "./paragraph-normalization.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import {
  transactRichDocument,
  type RichDocumentSnapshot,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Group adjacent selected paragraphs, within each existing parent, into a
 * list. Keep paragraph identity and formatting inside its new list item. */
export function createRichList(
  state: RichDocumentState,
  kind: "UL" | "OL",
  options: RichDocumentOptions,
): RichDocumentState {
  const requestedKind: string = kind;
  if (requestedKind !== "UL" && requestedKind !== "OL")
    throw new Error("Unsupported rich list kind");
  return changeRichList(state, kind, options);
}

export function removeRichList(
  state: RichDocumentState,
  options: RichDocumentOptions,
): RichDocumentState {
  return changeRichList(state, null, options);
}

/** Toggle the requested kind off only when every selected paragraph already
 * belongs to it; otherwise create or convert to that kind in one transaction. */
export function toggleRichList(
  state: RichDocumentState,
  kind: "UL" | "OL",
  options: RichDocumentOptions,
): RichDocumentState {
  const requestedKind: string = kind;
  if (requestedKind !== "UL" && requestedKind !== "OL")
    throw new Error("Unsupported rich list kind");
  return changeRichList(state, kind, options, true);
}

function changeRichList(
  state: RichDocumentState,
  kind: "UL" | "OL" | null,
  options: RichDocumentOptions,
  toggle = false,
  outsideLists = false,
): RichDocumentState {
  const normalized = normalizeRichParagraphs(
    state.current.root,
    state.current.treeSelection ??
      richSelectionPoints(state.current.root, state.current.selection, options.offsets),
    Math.min(state.current.selection.anchor, state.current.selection.focus),
    Math.max(state.current.selection.anchor, state.current.selection.focus),
    options.offsets,
  );
  const selection = richSelectionOffsets(normalized.root, normalized.selection, options.offsets);
  const selected = new Set(
    selectedRichParagraphs(
      { ...state.current, root: normalized.root, selection, treeSelection: normalized.selection },
      options.offsets,
    ),
  );
  const parents = new Map<RichHtmlNode, RichHtmlNode>();
  const normalizedLists: RichHtmlNode[] = [];
  const index = (node: RichHtmlNode): void => {
    if (options.offsets?.isEmbed?.(node)) return;
    if (node.tagName === "UL" || node.tagName === "OL") normalizedLists.push(node);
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
  if (kind !== null && existing.length && existing.every((list) => list?.tagName === kind)) {
    if (!toggle) return state;
    kind = null;
  }
  if (!outsideLists && existing.some(Boolean)) {
    // Paragraph normalization preserves existing list preorder, but can change
    // their child paths by grouping preceding inline siblings. Match that stable
    // order rather than applying normalized paths to the original tree.
    const sourceLists: RichHtmlNode[] = [];
    const collect = (node: RichHtmlNode): void => {
      if (options.offsets?.isEmbed?.(node)) return;
      if (node.tagName === "UL" || node.tagName === "OL") sourceLists.push(node);
      for (const child of node.childNodes) collect(child);
    };
    collect(state.current.root);
    if (sourceLists.length !== normalizedLists.length)
      throw new Error("Rich list normalization changed list identity");
    const conversions = new Map<RichHtmlNode, ReadonlySet<number>>();
    for (const list of new Set(existing)) {
      if (!list || list.tagName === kind) continue;
      const selectedItems = new Set<RichHtmlNode>();
      for (const paragraph of selected) {
        let item = paragraph;
        for (;;) {
          const parent = parents.get(item);
          if (!parent || parent === list) break;
          item = parent;
        }
        if (parents.get(item) === list && item.tagName === "LI") selectedItems.add(item);
      }

      const sourceList = sourceLists[normalizedLists.indexOf(list)];
      if (
        !sourceList ||
        sourceList.tagName !== list.tagName ||
        sourceList.childNodes.length !== list.childNodes.length
      )
        throw new Error("Rich list conversion requires stable list ancestry");
      conversions.set(
        sourceList,
        new Set(list.childNodes.flatMap((child, i) => (selectedItems.has(child) ? [i] : []))),
      );
    }
    const converted = conversions.size
      ? convertRichLists(state, conversions, kind, options)
      : state;
    if (kind === null || !existing.some((list) => !list)) return converted;
    const grouped = changeRichList(converted, kind, options, false, true);
    const merged = mergeRichLists(grouped, kind, options);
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
            children: merged.current.root.childNodes,
          },
        ],
        selection: merged.current.selection,
        treeSelection: merged.current.treeSelection,
      },
      options,
    );
  }

  if (kind === null) return state;
  if (outsideLists) {
    [...selected].forEach((paragraph, index) => {
      if (existing[index]) selected.delete(paragraph);
    });
    if (!selected.size) return state;
  }
  const points = [normalized.selection.anchor, normalized.selection.focus].map((point) => ({
    node: resolveRichTreePoint(normalized.root, point),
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
      if (!selected.has(requiredAt(node.childNodes, i, "Rich list child"))) {
        output.push(requiredAt(children, i++, "Normalized rich child"));
        continue;
      }
      const start = i;
      while (i < children.length && selected.has(requiredAt(node.childNodes, i, "Rich list child")))
        i++;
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
      if (point.node === node) {
        const mappedBoundary = boundary.get(point.offset);
        if (mappedBoundary) mapped[i] = mappedBoundary;
        else {
          const mappedOffset =
            node.nodeType === 3 || node.nodeType === 8 ? point.offset : indices.get(point.offset);
          if (mappedOffset === undefined) throw new RangeError("Rich list boundary is missing");
          mapped[i] = { node: result, offset: mappedOffset };
        }
      }
    });
    return result;
  };
  const root = visit(normalized.root);
  const treeSelection = {
    anchor: richTreePoint(
      root,
      requiredAt(mapped, 0, "Mapped selection").node,
      requiredAt(mapped, 0, "Mapped selection").offset,
    ),
    focus: richTreePoint(
      root,
      requiredAt(mapped, 1, "Mapped selection").node,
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

/** A kind is active only when all selected paragraphs belong to that kind.
 * Temporary paragraph normalization is used for targeting, never published. */
export function richListKind(
  document: RichDocumentSnapshot,
  offsets: RichDocumentOptions["offsets"] = {},
): "UL" | "OL" | null {
  try {
    const normalized = normalizeRichParagraphs(
      document.root,
      document.treeSelection ?? richSelectionPoints(document.root, document.selection, offsets),
      Math.min(document.selection.anchor, document.selection.focus),
      Math.max(document.selection.anchor, document.selection.focus),
      offsets,
    );
    const selected = selectedRichParagraphs(
      {
        ...document,
        root: normalized.root,
        selection: richSelectionOffsets(normalized.root, normalized.selection, offsets),
        treeSelection: normalized.selection,
      },
      offsets,
    );
    const kinds = new Set<"UL" | "OL" | null>();
    const visit = (node: RichHtmlNode, kind: "UL" | "OL" | null): void => {
      if (offsets.isEmbed?.(node)) return;
      const current = node.tagName === "UL" || node.tagName === "OL" ? node.tagName : kind;
      if (selected.has(node)) kinds.add(current);
      for (const child of node.childNodes) visit(child, current);
    };
    visit(normalized.root, null);
    return kinds.size === 1 ? (kinds.values().next().value ?? null) : null;
  } catch {
    return null;
  }
}
