/** What others changed, applied to a tree where it stands, and what becomes of
 * a selection in it. Nothing here parses or admits: the page asks it too. */
import { BLOCK_TAGS, buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type {
  RichTextEdit,
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../../../platform/renderer/rich-text-contract.ts";
import type { RichDocumentSnapshot } from "../../../platform/renderer/rich-editing-contract.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { EditingSelection } from "../editing-session-contract.ts";
import { movedOffset } from "./moved-offset.ts";
import { richSelectionPoints } from "./selection.ts";

type Path = readonly number[];

function assertRange(from: number, to: number, length: number): void {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length)
    throw new Error("Rich structural edit range is invalid");
}

/** The tree with one edit made. What the edit does not reach stays the same
 * objects. */
export function editRichTree(root: RichTextTreeNode, edit: RichTextEdit): RichTextTreeNode {
  const { path } = edit;
  const visit = (node: RichTextTreeNode, depth: number): RichTextTreeNode => {
    if (depth === path.length) return editNode(node, edit);
    const index = path[depth];
    if (
      index === undefined ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= node.childNodes.length
    )
      throw new Error("Rich structural edit path is invalid");
    return {
      ...node,
      childNodes: node.childNodes.map((child, i) =>
        i === index ? visit(child, depth + 1) : child,
      ),
    };
  };
  return visit(root, 0);
}

function editNode(node: RichTextTreeNode, edit: RichTextEdit): RichTextTreeNode {
  if (edit.type === "text") {
    if (node.nodeType !== 3) throw new Error("Rich text edit requires a text leaf");
    const text = node.data ?? "";
    assertRange(edit.from, edit.to, text.length);
    return { ...node, data: text.slice(0, edit.from) + edit.text + text.slice(edit.to) };
  }
  if (edit.type === "attributes") {
    if (node.nodeType !== 1) throw new Error("Rich attribute edit requires an element");
    return { ...node, attributes: edit.attributes };
  }
  if (node.nodeType !== 1 && node.nodeType !== 11)
    throw new Error("Rich child edit requires a container");
  assertRange(edit.from, edit.to, node.childNodes.length);
  return {
    ...node,
    childNodes: [
      ...node.childNodes.slice(0, edit.from),
      ...edit.children,
      ...node.childNodes.slice(edit.to),
    ],
  };
}

/** Which of two places comes first. A place is a path to a node and an offset
 * in it, as one list: what is in a node comes after the place before it. */
function compare(left: Path, right: Path): number {
  for (let depth = 0; ; depth++) {
    const a = left[depth],
      b = right[depth];
    if (a === undefined || b === undefined) return left.length - right.length;
    if (a !== b) return a - b;
  }
}
const placeOf = (point: RichTextTreePoint): Path => [...point.path, point.offset];

/** The places a selection begins and ends at, in the document's order. */
function endsOf(
  selection: RichTextTreeSelection,
): readonly [start: RichTextTreePoint, end: RichTextTreePoint] {
  const { anchor, focus } = selection;
  return compare(placeOf(anchor), placeOf(focus)) <= 0 ? [anchor, focus] : [focus, anchor];
}

const fragmentOf = (childNodes: readonly RichTextTreeNode[]): RichTextTreeNode => ({
  nodeType: 11,
  namespace: null,
  attributes: {},
  childNodes,
});
const reversed = (text: string): string => text.split("").reverse().join("");

/** `side` says where a place stays when something comes in exactly at it. */
function carryPoint(
  root: RichTextTreeNode,
  point: RichTextTreePoint,
  edit: RichTextEdit,
  side: "before" | "after",
  offsets: OffsetMapOpts,
): RichTextTreePoint {
  const { path } = edit;
  if (edit.type === "attributes" || path.some((index, depth) => index !== point.path[depth]))
    return point;
  const { from, to } = edit;
  const grown = (edit.type === "text" ? edit.text.length : edit.children.length) - (to - from);
  const index = point.path[path.length];
  if (index === undefined) {
    // In the text, or between the children, that the edit is about.
    const { offset } = point;
    if (offset < from || (offset === from && (side === "before" || to > from))) return point;
    return { path, offset: offset >= to ? offset + grown : from };
  }
  if (edit.type === "text" || index < from) return point;
  const inside = point.path.slice(path.length + 1);
  if (index >= to) return { path: [...path, index + grown, ...inside], offset: point.offset };
  if (!edit.children.length) return { path, offset: from };
  // Its paragraph is made anew: it stands at the letters it stood at.
  let parent = root;
  for (const at of path) {
    const child = parent.childNodes[at];
    if (!child) throw new Error("Rich structural edit path is invalid");
    parent = child;
  }
  const before = fragmentOf(parent.childNodes.slice(from, to)),
    after = fragmentOf(edit.children);
  const was = buildOffsetMap(before, offsets),
    now = buildOffsetMap(after, offsets);
  const node = resolveRichTreePoint(before, { ...point, path: [index - from, ...inside] });
  const offset = was.offsetOf(node, point.offset) ?? 0;
  const moved =
    side === "before"
      ? movedOffset(was.text, now.text, offset)
      : now.text.length -
        movedOffset(reversed(was.text), reversed(now.text), was.text.length - offset);
  const following: EditingSelection["bidi"] =
    side === "after" ? { level: 0, association: 1 } : undefined;
  const found = richSelectionPoints(
    after,
    { anchor: moved, focus: moved, ...(following ? { bidi: following } : {}) },
    offsets,
  ).focus;
  const [first, ...rest] = found.path;
  return first === undefined
    ? { path, offset: from + found.offset }
    : { path: [...path, from + first, ...rest], offset: found.offset };
}

/** Where a selection in `root` is once `edit` is made: at the letters it was
 * at. What comes in exactly at a caret comes after it, and what comes in at
 * either end of a selection stays outside. */
export function carryRichSelection(
  root: RichTextTreeNode,
  selection: RichTextTreeSelection,
  edit: RichTextEdit,
  offsets: OffsetMapOpts = {},
): RichTextTreeSelection {
  const [start, end] = endsOf(selection);
  if (compare(placeOf(start), placeOf(end)) === 0) {
    const caret = carryPoint(root, start, edit, "before", offsets);
    return { anchor: caret, focus: caret };
  }
  const first = carryPoint(root, start, edit, "after", offsets),
    last = carryPoint(root, end, edit, "before", offsets);
  return start === selection.anchor
    ? { anchor: first, focus: last }
    : { anchor: last, focus: first };
}

/** The innermost paragraph a place is in; its node under the root without one. */
function paragraphOf(root: RichTextTreeNode, point: RichTextTreePoint): Path {
  let node = root,
    length = 1;
  for (const [depth, index] of point.path.entries()) {
    const child = node.childNodes[index];
    if (!child) throw new Error("Rich selection path is invalid");
    if (child.nodeType === 1 && BLOCK_TAGS.has(child.tagName ?? "")) length = depth + 1;
    node = child;
  }
  return point.path.slice(0, length);
}

/** Whether edits change a paragraph the document's own selection is in, from
 * the first to the last: while text is composed, what it is composed in. */
export function reachesSelection(
  document: RichDocumentSnapshot,
  edits: readonly RichTextEdit[],
  offsets: OffsetMapOpts = {},
): boolean {
  let { root } = document;
  let selection = document.treeSelection ?? richSelectionPoints(root, document.selection, offsets);
  for (const edit of edits) {
    const [start, end] = endsOf(selection);
    const first = paragraphOf(root, start),
      last = paragraphOf(root, end);
    const lastIndex = last.at(-1);
    // Beside the paragraphs, and not in one: any of them may be meant.
    if (!first.length || lastIndex === undefined) return true;
    const after = [...last.slice(0, -1), lastIndex + 1];
    const { path } = edit;
    const isReached =
      edit.type === "children"
        ? compare([...path, edit.to], first) > 0 && compare([...path, edit.from], after) < 0
        : compare(path, first) >= 0 && compare(path, after) < 0;
    if (isReached) return true;
    selection = carryRichSelection(root, selection, edit, offsets);
    root = editRichTree(root, edit);
  }
  return false;
}
