import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import {
  buildOffsetMap,
  type OffsetMapOpts,
  type OffsetNode,
} from "../../../platform/text-offsets.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../../../platform/renderer/rich-text-contract.ts";
import { validEditingBidi, type EditingSelection } from "../editing-session-contract.ts";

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
  const anchor = map.pointAt(selection.anchor, bias(selection.anchor));
  const focus = map.pointAt(selection.focus, bias(selection.focus));
  const parents = new Map<OffsetNode, { parent: OffsetNode; index: number }>();
  const stack: OffsetNode[] = [root];
  let foundAnchor = false,
    foundFocus = false;
  while (stack.length && (!foundAnchor || !foundFocus)) {
    const node = stack.pop()!;
    foundAnchor ||= node === anchor.node;
    foundFocus ||= node === focus.node;
    if (foundAnchor && foundFocus) break;
    if (node.nodeType === 1 && options.isEmbed?.(node)) continue;
    for (let index = (node.childNodes?.length ?? 0) - 1; index >= 0; index--) {
      const child = node.childNodes![index];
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
  return Object.freeze({ anchor: a, focus: f });
}
