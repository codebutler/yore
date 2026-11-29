import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import {
  buildOffsetMap,
  type OffsetMapOpts,
  type OffsetNode,
  type OffsetMap,
  type OffsetPoint,
} from "../../../platform/text-offsets.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../../../platform/renderer/rich-text-contract.ts";
import { validEditingBidi, type EditingSelection } from "../editing-session-contract.ts";

function requiredAt<T>(items: ArrayLike<T>, index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Explicit following-side affinity must also reach atomic leaves. The legacy
 * offset map prefers text at shared boundaries, including preceding text when
 * the following leaf is a BR. Keep that compatibility default unchanged. */
export function richCaretPoint(
  root: RichTextTreeNode,
  map: OffsetMap,
  at: number,
  association: -1 | 0 | 1 = 0,
  options: OffsetMapOpts = {},
): OffsetPoint {
  if (association !== 1) return map.pointAt(at, "end");
  const stack = root.childNodes.map((node, index) => ({ node, parent: root, index })).reverse();
  while (stack.length) {
    const entry = stack.pop();
    if (!entry) break;
    const { node, parent, index } = entry;
    const atomic = node.tagName === "BR" || !!options.isEmbed?.(node);
    const span = map.spanOf(node);
    if (span && span.start === at && span.end > at) {
      if (node.nodeType === 3) return { node, offset: 0 };
      if (atomic) return { node: parent, offset: index };
    }
    if (!atomic)
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push({
          node: requiredAt(node.childNodes, i, "Rich tree child"),
          parent: node,
          index: i,
        });
  }
  return map.pointAt(at, "start");
}

/** Runs with the document owner, not the host's render loop. Both endpoints
 * resolve against the same tree and embed-aware offset map. */
export function richSelectionPoints(
  root: RichTextTreeNode,
  selection: EditingSelection,
  options: OffsetMapOpts = {},
): RichTextTreeSelection {
  const map = buildOffsetMap(root, options);
  if (
    ![selection.anchor, selection.focus].every(
      (value) => Number.isInteger(value) && value >= 0 && value <= map.length,
    ) ||
    !validEditingBidi(selection.bidi)
  )
    throw new Error("Rich selection is outside document offsets");
  const collapsed = selection.anchor === selection.focus;
  const bias = (position: number): "start" | "end" =>
    collapsed
      ? selection.bidi?.association === 1
        ? "start"
        : "end"
      : position === Math.min(selection.anchor, selection.focus)
        ? "start"
        : "end";
  const anchor =
    collapsed && selection.bidi?.association === 1
      ? richCaretPoint(root, map, selection.anchor, 1, options)
      : map.pointAt(selection.anchor, bias(selection.anchor));
  const focus = collapsed ? anchor : map.pointAt(selection.focus, bias(selection.focus));
  const parents = new Map<OffsetNode, { parent: OffsetNode; index: number }>();
  const stack: OffsetNode[] = [root];
  let foundAnchor = false,
    foundFocus = false;
  while (stack.length && (!foundAnchor || !foundFocus)) {
    const node = stack.pop();
    if (!node) break;
    foundAnchor ||= node === anchor.node;
    foundFocus ||= node === focus.node;
    if (foundAnchor && foundFocus) break;
    if (node.nodeType === 1 && options.isEmbed?.(node)) continue;
    const children = node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index--) {
      const child = requiredAt(children, index, "Rich tree child");
      parents.set(child, { parent: node, index });
      stack.push(child);
    }
  }
  const point = (value: typeof anchor): RichTextTreePoint => {
    const path: number[] = [];
    let node = value.node;
    while (node !== root) {
      const entry = parents.get(node);
      if (!entry) throw new Error("Rich selection point is outside its tree");
      path.push(entry.index);
      node = entry.parent;
    }
    return Object.freeze({ path: Object.freeze(path.reverse()), offset: value.offset });
  };
  return Object.freeze({ anchor: point(anchor), focus: point(focus) });
}

/** Resolve host boundaries only against their originating worker revision. */
export function richSelectionOffsets(
  root: RichTextTreeNode,
  selection: RichTextTreeSelection,
  options: OffsetMapOpts = {},
): EditingSelection {
  const anchor = resolveRichTreePoint(root, selection.anchor);
  const focus = resolveRichTreePoint(root, selection.focus);
  const map = buildOffsetMap(root, options);
  const a = map.offsetOf(anchor, selection.anchor.offset);
  const f = map.offsetOf(focus, selection.focus.offset);
  if (a === null || f === null)
    throw new Error("Rich selection boundary is outside editable content");
  if (a === f && anchor === focus && selection.anchor.offset === selection.focus.offset) {
    const start = richCaretPoint(root, map, a, 1, options),
      end = map.pointAt(a, "end");
    let startsHere = start.node === anchor && start.offset === selection.anchor.offset;
    // A host may report the empty item's container rather than the nested
    // inline wrapper containing its BR. Those boundaries have the same side.
    if (!startsHere && anchor.nodeType !== 3 && anchor.nodeType !== 8) {
      const descendants = anchor.childNodes.slice(selection.anchor.offset);
      while (descendants.length && !startsHere) {
        const node = descendants.pop();
        if (!node) break;
        startsHere = node === start.node;
        if (!options.isEmbed?.(node)) descendants.push(...node.childNodes);
      }
    }
    if (startsHere && (start.node !== end.node || start.offset !== end.offset)) {
      const bidi: NonNullable<EditingSelection["bidi"]> = { level: 0, association: 1 };
      return Object.freeze({
        anchor: a,
        focus: f,
        bidi: Object.freeze(bidi),
      });
    }
  }
  return Object.freeze({ anchor: a, focus: f });
}

/** Describe an exact node boundary produced by a structural command. */
export function richTreePoint(
  root: RichTextTreeNode,
  target: RichTextTreeNode,
  offset: number,
): RichTextTreePoint {
  const parents = new Map<RichTextTreeNode, { parent: RichTextTreeNode; index: number }>();
  const stack = [root];
  let found = false;
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (node === target) {
      found = true;
      break;
    }
    node.childNodes.forEach((child, index) => {
      parents.set(child, { parent: node, index });
      stack.push(child);
    });
  }
  if (!found) throw new Error("Rich boundary is outside its tree");
  const path: number[] = [];
  let node = target;
  while (node !== root) {
    const entry = parents.get(node);
    if (!entry) throw new Error("Rich boundary path is incomplete");
    path.push(entry.index);
    node = entry.parent;
  }
  const point = Object.freeze({ path: Object.freeze(path.reverse()), offset });
  resolveRichTreePoint(root, point);
  return point;
}

export function sameRichTreeSelection(
  a: RichTextTreeSelection | undefined,
  b: RichTextTreeSelection | undefined,
): boolean {
  if (!a || !b) return a === b;
  const samePoint = (left: RichTextTreePoint, right: RichTextTreePoint) =>
    left.offset === right.offset &&
    left.path.length === right.path.length &&
    left.path.every((index, depth) => index === right.path[depth]);
  return samePoint(a.anchor, b.anchor) && samePoint(a.focus, b.focus);
}

/** Empty containers share flat offset zero with later content. Preserve the
 * first editable structural boundary when opening, without changing source. */
export function initialRichCaret(
  root: RichTextTreeNode,
  options: OffsetMapOpts = {},
): RichTextTreePoint | undefined {
  const containers = new Set([
    "P",
    "DIV",
    "PRE",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "TD",
    "TH",
    "BLOCKQUOTE",
    "SPAN",
    "A",
    "B",
    "STRONG",
    "I",
    "EM",
    "U",
    "S",
    "STRIKE",
    "SUB",
    "SUP",
    "FONT",
  ]);
  const stack = root.childNodes.map((node, index) => ({ node, path: [index] })).reverse();
  const map = buildOffsetMap(root, options);
  const ordinary = map.pointAt(0, "end");
  while (stack.length) {
    const entry = stack.pop();
    if (!entry) break;
    const { node, path } = entry;
    if (node.nodeType === 8) continue;
    if (node.tagName === "BR" || options.isEmbed?.(node)) return undefined;
    if (node.attributes.contenteditable === "false" || node.tagName === "TEMPLATE") continue;
    if (
      node.nodeType === 3 ||
      (containers.has(node.tagName ?? "") && node.childNodes.every((child) => child.nodeType === 8))
    ) {
      if (ordinary.node === node && ordinary.offset === 0) return undefined;
      if (map.offsetOf(node, 0) !== 0) return undefined;
      return Object.freeze({ path: Object.freeze(path), offset: 0 });
    }
    for (let index = node.childNodes.length - 1; index >= 0; index--)
      stack.push({
        node: requiredAt(node.childNodes, index, "Rich tree child"),
        path: [...path, index],
      });
  }
  return undefined;
}
