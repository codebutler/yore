import { richParagraphAlignmentAttributes } from "../../../platform/renderer/rich-text-style.ts";
import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richCaretPoint, richSelectionPoints, richSelectionOffsets } from "./selection.ts";
import { normalizeRichParagraphs } from "./paragraph-normalization.ts";
import {
  transactRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
  type RichDocumentSnapshot,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

// A quote is a paragraph style (the word processor's "Quote"): a BLOCKQUOTE
// of inline content is retagged like any paragraph.
const paragraphs = new Set(["P", "DIV", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);
import type { RichParagraphTag } from "../../../platform/renderer/rich-editing-contract.ts";
export type { RichParagraphTag } from "../../../platform/renderer/rich-editing-contract.ts";

/** Retag leaf paragraphs without rebuilding their inline children or identity.
 * Structural list/table containers must never become headings. */
export function formatRichBlock(
  state: RichDocumentState,
  tag: RichParagraphTag,
  options: RichDocumentOptions,
): RichDocumentState {
  if (!paragraphs.has(tag)) throw new Error("Unsupported rich paragraph tag");
  return formatParagraphs(state, { tag }, options);
}

export function alignRichBlock(
  state: RichDocumentState,
  alignment: "left" | "center" | "right" | "justify",
  options: RichDocumentOptions,
): RichDocumentState {
  if (!["left", "center", "right", "justify"].includes(alignment))
    throw new Error("Unsupported rich paragraph alignment");
  return formatParagraphs(state, { alignment }, options);
}

function formatParagraphs(
  state: RichDocumentState,
  format: { tag?: RichParagraphTag; alignment?: "left" | "center" | "right" | "justify" },
  options: RichDocumentOptions,
): RichDocumentState {
  const original = state;
  const normalized = normalizeRichParagraphs(
    state.current.root,
    state.current.treeSelection ??
      richSelectionPoints(state.current.root, state.current.selection, options.offsets),
    Math.min(state.current.selection.anchor, state.current.selection.focus),
    Math.max(state.current.selection.anchor, state.current.selection.focus),
    options.offsets,
    format.tag,
  );
  if (normalized.root !== state.current.root)
    state = {
      ...state,
      current: {
        ...state.current,
        root: normalized.root,
        treeSelection: normalized.selection,
        selection: richSelectionOffsets(normalized.root, normalized.selection, options.offsets),
      },
    };
  const root = state.current.root;
  const selected = selectedRichParagraphs(state.current, options.offsets);
  const updates = new Map<RichHtmlNode, RichHtmlNode>();
  for (const node of selected) {
    const attributes = format.alignment
      ? richParagraphAlignmentAttributes(node.attributes, format.alignment)
      : node.attributes;
    const tagName = format.tag ?? node.tagName;
    if (attributes !== node.attributes || tagName !== node.tagName)
      updates.set(node, { ...node, attributes, tagName });
  }
  if (state === original && !updates.size) return state;
  const change = (node: RichHtmlNode): RichHtmlNode => ({
    ...(updates.get(node) ?? node),
    childNodes: node.childNodes.map(change),
  });
  const changed = change(root);
  return transactRichDocument(
    original,
    {
      baseRevision: state.revision,
      label: format.alignment ? "Paragraph alignment" : "Paragraph format",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: original.current.root.childNodes.length,
          children: changed.childNodes,
        },
      ],
      selection: state.current.selection,
      treeSelection: state.current.treeSelection,
    },
    options,
  );
}

export function selectedRichParagraphs(
  document: RichDocumentSnapshot,
  options: OffsetMapOpts = {},
): ReadonlySet<RichHtmlNode> {
  const root = document.root;
  const map = buildOffsetMap(root, options);
  const { anchor, focus } = document.selection;
  const from = Math.min(anchor, focus),
    to = Math.max(anchor, focus);
  const parents = new Map<RichHtmlNode, RichHtmlNode>();
  const leaves: RichHtmlNode[] = [];
  const isBlock = (node: RichHtmlNode) =>
    (options?.isBlock ?? ((name: string) => BLOCK_TAGS.has(name)))(node.tagName ?? "");
  const visit = (node: RichHtmlNode): boolean => {
    if (options?.isEmbed?.(node)) return false;
    let nested = false;
    for (const child of node.childNodes) {
      parents.set(child, node);
      nested = visit(child) || nested;
    }
    if (
      node.namespace === "http://www.w3.org/1999/xhtml" &&
      paragraphs.has(node.tagName ?? "") &&
      !nested
    )
      leaves.push(node);
    return nested || isBlock(node);
  };
  visit(root);
  const selected = new Set<RichHtmlNode>();
  if (from === to) {
    const point = document.treeSelection
      ? {
          node: resolveRichTreePoint(root, document.treeSelection.focus),
          offset: document.treeSelection.focus.offset,
        }
      : richCaretPoint(root, map, focus, document.selection.bidi?.association, options);
    let node = point.node as RichHtmlNode;
    while (node !== root && !leaves.includes(node)) node = parents.get(node) ?? root;
    if (node !== root) selected.add(node);
    else {
      // Element-boundary carets have no paragraph ancestor. Prefer the first
      // paragraph after the boundary, then the last one before it. Stay within
      // this container: an empty cell must not format a neighboring cell.
      const find = (nodes: readonly RichHtmlNode[], reverse: boolean): RichHtmlNode | undefined => {
        const ordered = reverse ? [...nodes].reverse() : nodes;
        for (const child of ordered) {
          if (options?.isEmbed?.(child)) continue;
          if (leaves.includes(child)) return child;
          const nested = find(child.childNodes, reverse);
          if (nested) return nested;
        }
        return undefined;
      };
      const container = point.node as RichHtmlNode;
      if (container.nodeType !== 3 && container.nodeType !== 8) {
        const paragraph =
          find(container.childNodes.slice(point.offset), false) ??
          find(container.childNodes.slice(0, point.offset), true);
        if (paragraph) selected.add(paragraph);
      }
    }
  } else {
    for (const node of leaves) {
      const span = map.spanOf(node);
      if (span && span.start < to && span.end > from) selected.add(node);
    }
    // Reject uncovered text rather than silently formatting only part of a range.
    const check = (node: RichHtmlNode, covered: boolean): void => {
      if (options?.isEmbed?.(node)) return;
      covered ||= selected.has(node);
      const span = map.spanOf(node);
      if (node.nodeType === 3 && span && span.start < to && span.end > from && !covered)
        throw new Error("Rich paragraph formatting requires paragraph normalization");
      for (const child of node.childNodes) check(child, covered);
    };
    check(root, false);
  }
  if (!selected.size) throw new Error("Rich paragraph formatting requires paragraph normalization");
  return selected;
}
