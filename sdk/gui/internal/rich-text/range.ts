import {
  buildOffsetMap,
  type OffsetMapOpts,
  type OffsetNode,
  type OffsetPoint,
} from "../../../platform/text-offsets.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

interface MutableNode extends Omit<RichHtmlNode, "childNodes" | "data"> {
  data?: string;
  childNodes: MutableNode[];
}
interface Position {
  node: MutableNode;
  offset: number;
}
interface Order {
  before: number;
  after: number;
  points: readonly number[];
}

function requiredAt<T>(items: ArrayLike<T>, index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Structural equivalent of Range.deleteContents()/insertNode(), for retained
 * offset-range replacement and paste. This deliberately does not implement
 * keyboard block joining: typing/backspace have their own structural commands.
 * The input is untouched; callers admit the resulting tree in one transaction. */
export function replaceRichRange(
  root: RichHtmlNode,
  range: { readonly from: number; readonly to: number },
  replacement: readonly RichHtmlNode[],
  options: OffsetMapOpts = {},
  startBias: "start" | "end" = "start",
  collapsedPoint?: OffsetPoint,
  // Keyboard replacement retains the start's typing context. Programmatic
  // Range replacement keeps the DOM Range collapse rule by default.
  collapseAtStart = false,
  // Paste: blocks in the replacement split the paragraph (and the inline
  // elements) around the insertion point, as a browser's paste does, instead
  // of landing inside it as Range.insertNode would.
  splitBlocks = false,
): {
  readonly root: RichHtmlNode;
  /** Structural commands can identify surviving copies without guessing paths. A
   * replacement that is one piece of text may have none: ask `placeOf`. */
  readonly copyOf: (source: RichHtmlNode) => RichHtmlNode | undefined;
  /** Where a place in a piece of replacement text is now. Text that goes in at a
   * boundary inside a text node is part of that node. */
  readonly placeOf: (
    source: RichHtmlNode,
    offset: number,
  ) => { readonly node: RichHtmlNode; readonly offset: number } | undefined;
  readonly caret: number;
  /** Inserted nodes' offset span, distinct from an element-boundary caret. */
  readonly inserted: { readonly start: number; readonly end: number } | null;
} {
  const offsetMap = buildOffsetMap(root, options);
  if (
    ![range.from, range.to].every(
      (value) => Number.isInteger(value) && value >= 0 && value <= offsetMap.length,
    )
  )
    throw new Error("Rich replacement range is outside document offsets");
  if (
    collapsedPoint &&
    (range.from !== range.to ||
      !Number.isInteger(collapsedPoint.offset) ||
      collapsedPoint.offset < 0 ||
      collapsedPoint.offset >
        (collapsedPoint.node.nodeType === 3 || collapsedPoint.node.nodeType === 8
          ? (collapsedPoint.node.data ?? "").length
          : (collapsedPoint.node.childNodes?.length ?? 0)) ||
      offsetMap.offsetOf(collapsedPoint.node, collapsedPoint.offset) !== range.from)
  )
    throw new Error("Rich replacement collapse point does not match its range");
  const copies = new Map<OffsetNode, MutableNode>();
  const parents = new Map<MutableNode, MutableNode>();
  const originals = new Map<OffsetNode, RichHtmlNode>();
  const clone = (node: RichHtmlNode, parent?: MutableNode): MutableNode => {
    const copy: MutableNode = { ...node, childNodes: [] };
    copies.set(node, copy);
    originals.set(copy, node);
    if (parent) parents.set(copy, parent);
    copy.childNodes = node.childNodes.map((child) => clone(child, copy));
    return copy;
  };
  const result = clone(root);
  const position = (point: OffsetPoint): Position => {
    const node = copies.get(point.node);
    if (!node) throw new Error("Rich range boundary is outside its cloned tree");
    return { node, offset: point.offset };
  };
  let start = position(
    collapsedPoint ?? offsetMap.pointAt(Math.min(range.from, range.to), startBias),
  );
  const end = position(collapsedPoint ?? offsetMap.pointAt(Math.max(range.from, range.to), "end"));

  // Order structural boundary points, including zero-length text, comments and
  // empty elements. Flat-text spans alone cannot distinguish these boundaries.
  let cursor = 0;
  const order = new Map<MutableNode, Order>();
  const index = (node: MutableNode, before: number): number => {
    const points: number[] = [++cursor];
    if (node.nodeType === 3 || node.nodeType === 8) {
      cursor += (node.data ?? "").length;
    } else
      for (const child of node.childNodes) {
        index(child, cursor);
        points.push(cursor);
      }
    const after = ++cursor;
    order.set(node, { before, after, points });
    return after;
  };
  index(result, cursor);
  const rank = (point: Position): number => {
    const location = order.get(point.node);
    if (!location) throw new Error("Rich range boundary has no structural order");
    return point.node.nodeType === 3 || point.node.nodeType === 8
      ? requiredAt(location.points, 0, "Text boundary") + point.offset
      : requiredAt(location.points, point.offset, "Element boundary");
  };
  // Range.setEnd before its start collapses at end, as the existing host does.
  if (rank(start) > rank(end)) start = end;
  const from = rank(start);
  const to = rank(end);
  const contains = (ancestor: MutableNode, node: MutableNode): boolean => {
    for (
      let candidate: MutableNode | undefined = node;
      candidate;
      candidate = parents.get(candidate)
    )
      if (candidate === ancestor) return true;
    return false;
  };
  let collapsed = { ...start };
  if (!collapseAtStart && start.node !== end.node && !contains(start.node, end.node)) {
    let branch = start.node;
    for (;;) {
      const ancestor = parents.get(branch);
      if (!ancestor || contains(ancestor, end.node)) break;
      branch = ancestor;
    }
    const parent = parents.get(branch);
    if (!parent) throw new Error("Rich range collapse branch has no parent");
    collapsed = { node: parent, offset: parent.childNodes.indexOf(branch) + 1 };
  }
  const remove = (node: MutableNode): void => {
    if (node.nodeType === 3) {
      const text = node.data ?? "";
      const a = node === start.node ? start.offset : 0;
      const b = node === end.node ? end.offset : text.length;
      if (node === start.node || node === end.node) node.data = text.slice(0, a) + text.slice(b);
      return;
    }
    const kept: MutableNode[] = [];
    node.childNodes.forEach((child) => {
      const span = order.get(child);
      if (!span) throw new Error("Rich range child has no structural order");
      if (!(from < to && from <= span.before && span.after <= to)) {
        remove(child);
        kept.push(child);
      }
    });
    node.childNodes = kept;
  };
  // Track the collapse boundary against original indices, not a progressively
  // decremented offset while inspecting later siblings.
  const collapsedIndex = collapsed.offset;
  const collapsedChildren = collapsed.node.childNodes;
  if (from < to) {
    remove(result);
    if (collapsed.node.nodeType !== 3) {
      const retained = new Set(collapsed.node.childNodes);
      collapsed.offset = collapsedChildren
        .slice(0, collapsedIndex)
        .filter((child) => retained.has(child)).length;
    }
  }
  let inserted: MutableNode[] = [];
  let joined: { source: RichHtmlNode; node: MutableNode; from: number; length: number } | null =
    null;
  const only = replacement.length === 1 ? replacement[0] : undefined;
  if (only?.nodeType === 3 && collapsed.node.nodeType === 3) {
    // A node of its own for each typed letter, and one for the text after it,
    // makes every letter slower than the last.
    const { node, offset: from } = collapsed;
    const text = node.data ?? "";
    const added = only.data ?? "";
    node.data = text.slice(0, from) + added + text.slice(from);
    joined = { source: only, node, from, length: added.length };
    collapsed = { node, offset: from + added.length };
  } else if (replacement.length) {
    if (collapsed.node.nodeType === 3) {
      const textNode = collapsed.node;
      const parent = parents.get(textNode);
      if (!parent) throw new Error("Rich text replacement target has no parent");
      const index = parent.childNodes.indexOf(textNode);
      const tail: MutableNode = {
        ...textNode,
        data: (textNode.data ?? "").slice(collapsed.offset),
        childNodes: [],
      };
      textNode.data = (textNode.data ?? "").slice(0, collapsed.offset);
      parents.set(tail, parent);
      parent.childNodes.splice(index + 1, 0, tail);
      collapsed = { node: parent, offset: index + 1 };
    }
    inserted = replacement.map((node) => clone(node, collapsed.node));
    collapsed.node.childNodes.splice(collapsed.offset, 0, ...inserted);
    collapsed.offset += inserted.length;
    if (splitBlocks && inserted.some(isBlock) && !holdsBlocks(collapsed.node))
      collapsed = liftBlocks(collapsed.node, collapsed.offset - inserted.length, inserted, parents);
  }
  const isEmbed = options.isEmbed;
  const mapped = buildOffsetMap(result, {
    ...options,
    ...(isEmbed ? { isEmbed: (node: OffsetNode) => isEmbed(originals.get(node) ?? node) } : {}),
  });
  const caret = mapped.offsetOf(collapsed.node, collapsed.offset);
  if (caret === null) throw new Error("Rich replacement lost its collapse boundary");
  const firstNode = inserted[0];
  const lastNode = inserted.at(-1);
  const first = firstNode ? mapped.spanOf(firstNode) : null;
  const last = lastNode ? mapped.spanOf(lastNode) : null;
  return {
    root: result,
    copyOf: (source) => copies.get(source),
    placeOf: (source, offset) => {
      if (joined?.source === source) return { node: joined.node, offset: joined.from + offset };
      const node = copies.get(source);
      return node && { node, offset };
    },
    caret,
    inserted: joined
      ? { start: caret - joined.length, end: caret }
      : first && last
        ? { start: first.start, end: last.end }
        : null,
  };
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "TABLE",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "HR",
  "DL",
]);
/** Elements whose content may be blocks (the rest hold only phrasing). */
const FLOW_TAGS = new Set(["DIV", "LI", "TD", "TH", "BLOCKQUOTE", "DD", "BODY", "HTML"]);
const isBlock = (node: MutableNode): boolean =>
  node.nodeType === 1 && BLOCK_TAGS.has(node.tagName ?? "");
const holdsBlocks = (node: MutableNode): boolean =>
  node.nodeType !== 1 || FLOW_TAGS.has(node.tagName ?? "");
/** Whether a split-off half shows anything (text other than white space, or
 *  an element of its own, such as a line break or an object). */
const hasContent = (node: MutableNode): boolean =>
  node.nodeType === 3
    ? /\S/.test(node.data ?? "")
    : node.nodeType === 1 && (!node.childNodes.length ? true : node.childNodes.some(hasContent));

/** Moves the inserted nodes out of `parent` (and every ancestor that cannot
 *  hold blocks) by splitting each around them: the content before stays in
 *  the first half, the content after in a copy, both dropped when empty. A
 *  run of inline nodes among the inserted blocks becomes a paragraph. Returns
 *  where the caret goes: the start of the following half, or after the
 *  inserted nodes when nothing follows. */
function liftBlocks(
  parent: MutableNode,
  at: number,
  inserted: MutableNode[],
  parents: Map<MutableNode, MutableNode>,
): Position {
  let container = parent;
  let first = at;
  let moving: MutableNode[] = inserted;
  let following: MutableNode | null = null;
  while (!holdsBlocks(container)) {
    const outer = parents.get(container);
    if (!outer) break;
    const tail: MutableNode = {
      ...container,
      childNodes: container.childNodes.slice(first + moving.length),
    };
    container.childNodes = container.childNodes.slice(0, first);
    for (const child of tail.childNodes) parents.set(child, tail);
    const index = outer.childNodes.indexOf(container);
    const before = hasContent(container) ? [container] : [];
    const after = hasContent(tail) ? [tail] : [];
    if (after.length) parents.set(tail, outer);
    outer.childNodes.splice(index, 1, ...before, ...moving, ...after);
    for (const node of moving) parents.set(node, outer);
    following = after[0] ?? null;
    first = index + before.length;
    container = outer;
  }
  // Inline nodes now sitting among blocks become paragraphs of their own.
  const placed: MutableNode[] = [];
  let run: MutableNode[] = [];
  const flush = () => {
    if (run.some(hasContent)) {
      const paragraph: MutableNode = {
        nodeType: 1,
        tagName: "P",
        namespace: "http://www.w3.org/1999/xhtml",
        attributes: {},
        childNodes: run,
      };
      for (const node of run) parents.set(node, paragraph);
      parents.set(paragraph, container);
      placed.push(paragraph);
    }
    run = [];
  };
  for (const node of moving) {
    if (isBlock(node)) {
      flush();
      placed.push(node);
    } else run.push(node);
  }
  flush();
  container.childNodes.splice(first, moving.length, ...placed);
  moving = placed;
  return following
    ? { node: following, offset: 0 }
    : { node: container, offset: first + moving.length };
}

export function richTextLeaf(data: string): RichHtmlNode {
  return { nodeType: 3, data, namespace: null, attributes: {}, childNodes: [] };
}
/** Plain paste normalizes OS line endings and emits explicit line breaks. */
export function richPasteNodes(text: string): readonly RichHtmlNode[] {
  const nodes: RichHtmlNode[] = [];
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, i) => {
      if (i)
        nodes.push({
          nodeType: 1,
          tagName: "BR",
          namespace: "http://www.w3.org/1999/xhtml",
          attributes: {},
          childNodes: [],
        });
      if (line) nodes.push(richTextLeaf(line));
    });
  return nodes;
}
