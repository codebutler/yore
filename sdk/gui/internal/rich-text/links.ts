import { propertyAt } from "../../../std/record.ts";
import { requiredValue } from "../invariant.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type {
  RichTextLinkInfo,
  RichTextTreePoint,
} from "../../../platform/renderer/rich-text-contract.ts";
import { richSelectionPoints, richSelectionOffsets, richTreePoint } from "./selection.ts";
import { replaceRichRange, richTextLeaf } from "./range.ts";
import {
  transactRichDocument,
  type RichDocumentSnapshot,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

const textContent = (node: RichHtmlNode): string =>
  node.nodeType === 3 ? (node.data ?? "") : node.childNodes.map(textContent).join("");
function anchorAt(
  document: RichDocumentSnapshot,
  at: number,
  options: RichDocumentOptions["offsets"] = {},
) {
  const map = buildOffsetMap(document.root, options);
  if (!Number.isInteger(at) || at < 0 || at > map.length)
    throw new Error("Rich link position is outside document offsets");
  const parents = new Map<RichHtmlNode, RichHtmlNode>();
  const visit = (node: RichHtmlNode): void => {
    if (options.isEmbed?.(node)) return;
    for (const child of node.childNodes) {
      parents.set(child, node);
      visit(child);
    }
  };
  visit(document.root);
  const selection = document.selection;
  const exact =
    selection.anchor === selection.focus && selection.focus === at
      ? document.treeSelection?.focus
      : undefined;
  let node = (
    exact ? resolveRichTreePoint(document.root, exact) : map.pointAt(at, "start").node
  ) as RichHtmlNode | undefined;
  while (node && node !== document.root) {
    if (node.namespace === "http://www.w3.org/1999/xhtml" && node.tagName === "A")
      return { node, map };
    node = parents.get(node);
  }
  return { node: undefined, map };
}

/** Retain exact caret affinity at a link's trailing edge. */
export function richLinkAt(
  document: RichDocumentSnapshot,
  at: number,
  options: RichDocumentOptions["offsets"] = {},
): RichTextLinkInfo | null {
  const { node, map } = anchorAt(document, at, options);
  if (!node) return null;
  const span = requiredValue(map.spanOf(node), "links.ts: expected map.spanOf(node)");
  return {
    from: span.start,
    to: span.end,
    href: propertyAt(node.attributes, "href") ?? "",
    text: textContent(node),
  };
}

/** Revision-bound link dialog command. Retargeting preserves inline structure;
 * explicit replacement text replaces it. Unlink retains unrelated attributes. */
export function setRichLink(
  state: RichDocumentState,
  command: {
    readonly range: { readonly from: number; readonly to: number };
    readonly href: string | null;
    readonly text?: string;
  },
  options: RichDocumentOptions,
): RichDocumentState {
  const original = state.current,
    { from, to } = command.range;
  const { node: existing, map } = anchorAt(original, from, options.offsets);
  if (!Number.isInteger(to) || to < from || to > map.length)
    throw new Error("Rich link range is outside document offsets");
  if (command.href === null && !existing) return state;
  if (command.href !== null && !options.policy.allowUrl("href", command.href))
    throw new Error("Rich link URL is not allowed");
  const selection =
    original.treeSelection ??
    richSelectionPoints(original.root, original.selection, options.offsets);
  if (!existing) {
    const leaf = richTextLeaf(
      command.text ?? requiredValue(command.href, "links.ts: expected command.href"),
    );
    const anchor: RichHtmlNode = {
      nodeType: 1,
      namespace: "http://www.w3.org/1999/xhtml",
      tagName: "A",
      attributes: {
        href: requiredValue(command.href, "links.ts: expected command.href"),
        target: "_blank",
        rel: "noopener noreferrer",
      },
      childNodes: [leaf],
    };
    const exact =
      from === to && original.selection.anchor === from && original.selection.focus === from
        ? {
            node: resolveRichTreePoint(original.root, selection.focus),
            offset: selection.focus.offset,
          }
        : undefined;
    const replaced = replaceRichRange(
      original.root,
      command.range,
      [anchor],
      options.offsets,
      "start",
      exact,
    );
    const inserted = replaced.copyOf(leaf);
    if (!inserted) throw new Error("Rich link insertion lost its text");
    const point = richTreePoint(
      replaced.root,
      inserted,
      requiredValue(leaf.data, "links.ts: expected leaf.data").length,
    );
    const treeSelection = { anchor: point, focus: point };
    return transactRichDocument(
      state,
      {
        baseRevision: state.revision,
        label: "Insert link",
        edits: [
          {
            type: "children",
            path: [],
            from: 0,
            to: original.root.childNodes.length,
            children: replaced.root.childNodes,
          },
        ],
        selection: richSelectionOffsets(replaced.root, treeSelection, options.offsets),
        treeSelection,
      },
      options,
    );
  }
  const path = richTreePoint(original.root, existing, 0).path;
  if (command.href !== null) {
    const attributes = {
      ...existing.attributes,
      href: command.href,
      target: "_blank",
      rel: "noopener noreferrer",
    };
    const replaceText = command.text !== undefined && command.text !== textContent(existing);
    if (
      !replaceText &&
      Object.entries(attributes).every(([key, value]) => existing.attributes[key] === value)
    )
      return state;
    if (!replaceText)
      return transactRichDocument(
        state,
        {
          baseRevision: state.revision,
          label: "Edit link",
          edits: [{ type: "attributes", path, attributes }],
          selection: original.selection,
          treeSelection: selection,
        },
        options,
      );
    const leaf = richTextLeaf(command.text);
    const point = { path: [...path, 0], offset: command.text.length };
    const caret =
      requiredValue(map.spanOf(existing), "links.ts: expected map.spanOf(existing)").start +
      command.text.length;
    return transactRichDocument(
      state,
      {
        baseRevision: state.revision,
        label: "Edit link",
        edits: [
          { type: "attributes", path, attributes },
          { type: "children", path, from: 0, to: existing.childNodes.length, children: [leaf] },
        ],
        selection: { anchor: caret, focus: caret },
        treeSelection: { anchor: point, focus: point },
      },
      options,
    );
  }
  const attributes = { ...existing.attributes };
  for (const name of ["href", "target", "rel", "download", "ping", "hreflang", "referrerpolicy"])
    Reflect.deleteProperty(attributes, name);
  const retainWrapper = Object.keys(attributes).length > 0;
  const parentPath = path.slice(0, -1),
    index = requiredValue(path.at(-1), "links.ts: expected path.at(-1)");
  const children = retainWrapper
    ? [{ ...existing, tagName: "SPAN", attributes }]
    : existing.childNodes;
  const relocate = (point: RichTextTreePoint): RichTextTreePoint => {
    if (retainWrapper || !parentPath.every((part, i) => point.path[i] === part)) return point;
    if (point.path.length === parentPath.length)
      return {
        ...point,
        offset: point.offset > index ? point.offset + children.length - 1 : point.offset,
      };
    const sibling = point.path[parentPath.length];
    if (sibling === undefined) return point;
    if (sibling > index)
      return {
        ...point,
        path: [
          ...parentPath,
          sibling + children.length - 1,
          ...point.path.slice(parentPath.length + 1),
        ],
      };
    if (sibling !== index) return point;
    if (point.path.length === path.length)
      return { path: parentPath, offset: index + point.offset };
    return {
      ...point,
      path: [
        ...parentPath,
        index + (point.path[path.length] ?? 0),
        ...point.path.slice(path.length + 1),
      ],
    };
  };
  const treeSelection = { anchor: relocate(selection.anchor), focus: relocate(selection.focus) };
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Remove link",
      edits: [{ type: "children", path: parentPath, from: index, to: index + 1, children }],
      selection: original.selection,
      treeSelection,
    },
    options,
  );
}
