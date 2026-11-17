import { requiredValue } from "../invariant.ts";
import { richCaretPoint, richTreePoint } from "./selection.ts";
import { BLOCK_TAGS, buildOffsetMap } from "../../../platform/text-offsets.ts";
import { replaceRichRange } from "./range.ts";
import {
  transactRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const joinable = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI"]);

/** Keyboard deletion must distinguish a rendered paragraph boundary from a
 * literal BR/text newline. Range.deleteContents alone can remove the whole block
 * that contributed a synthetic LF. Unsupported structural conversions reject
 * before publishing; no partial edit or formatting loss is admitted. */
export function deleteRichDocument(
  state: RichDocumentState,
  direction: number,
  options: RichDocumentOptions,
  label: "Delete" | "Cut" = "Delete",
): RichDocumentState {
  if (direction !== -1 && direction !== 1) throw new Error("Invalid rich deletion direction");
  const root = state.current.root;
  const map = buildOffsetMap(root, options.offsets);
  const selection = state.current.selection;
  let from = Math.min(selection.anchor, selection.focus);
  let to = Math.max(selection.anchor, selection.focus);
  if (from === to) {
    const point = richCaretPoint(root, map, from, selection.bidi?.association, options.offsets);
    const boundary =
      state.current.treeSelection?.focus ??
      richTreePoint(root, point.node as RichHtmlNode, point.offset);
    let node = root;
    let cell: RichHtmlNode | undefined;
    for (const index of boundary.path) {
      const child = node.childNodes[index];
      if (!child) throw new Error("Rich deletion boundary path is invalid");
      node = child;
      if (node.tagName === "TD" || node.tagName === "TH") cell = node;
    }
    if (cell) {
      const span = requiredValue(map.spanOf(cell), "deletion.ts: expected map.spanOf(cell)");
      let end = span.start;
      const leaves = [...cell.childNodes];
      while (leaves.length) {
        const leaf = requiredValue(leaves.pop(), "deletion.ts: expected leaves.pop()");
        if (leaf.nodeType === 3 || leaf.tagName === "BR" || options.offsets?.isEmbed?.(leaf))
          end = Math.max(end, map.spanOf(leaf)?.end ?? end);
        else leaves.push(...leaf.childNodes);
      }
      if ((direction < 0 && from <= span.start) || (direction > 0 && from >= end)) return state;
    }
    const at = direction < 0 ? from - 1 : from;
    // Iterate boundaries: Bun's containing(1) on "a👩🏽‍💻b" currently reports
    // a combined "a👩🏽‍💻" span starting at zero, unlike its segment iterator.
    let found = false;
    for (const segment of graphemes.segment(map.text)) {
      const end = segment.index + segment.segment.length;
      if (segment.index <= at && at < end) {
        from = segment.index;
        to = end;
        // Browser Backspace peels one scalar from non-emoji composed text
        // (accents, vowel signs and conjuncts); Forward Delete removes the
        // grapheme. Emoji sequences and CRLF remain indivisible.
        if (
          direction < 0 &&
          selection.focus === end &&
          segment.segment !== "\r\n" &&
          !/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20e3]/u.test(
            segment.segment,
          )
        )
          from =
            end -
            requiredValue(
              Array.from(segment.segment).at(-1),
              "deletion.ts: expected Array.from(segment.segment).at(-1)",
            ).length;
        found = true;
        break;
      }
    }
    if (!found) return state;
  }
  const isBlock = options.offsets?.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag));
  const parents = new Map<RichHtmlNode, { parent: RichHtmlNode; index: number }>();
  const touched = new Set<RichHtmlNode>();
  const boundaries: { node: RichHtmlNode; at: number }[] = [];
  const stack = [root];
  while (stack.length) {
    const node = requiredValue(stack.pop(), "deletion.ts: expected stack.pop()");
    if (node.nodeType === 1 && options.offsets?.isEmbed?.(node)) continue;
    const span = map.spanOf(node);
    if (
      span &&
      span.start < to &&
      span.end > from &&
      (joinable.has(node.tagName ?? "") || node.tagName === "TD" || node.tagName === "TH")
    )
      touched.add(node);
    if (span && node.nodeType === 1 && isBlock((node.tagName ?? "").toUpperCase())) {
      const childrenEnd = node.childNodes.reduce(
        (end, child) => Math.max(end, map.spanOf(child)?.end ?? end),
        span.start,
      );
      if (span.end > childrenEnd && span.end - 1 >= from && span.end - 1 < to)
        boundaries.push({ node, at: span.end - 1 });
    }
    node.childNodes.forEach((child, index) => {
      parents.set(child, { parent: node, index });
      stack.push(child);
    });
  }
  const leafBlock = (node: RichHtmlNode): boolean => {
    const descendants = [...node.childNodes];
    while (descendants.length) {
      const child = requiredValue(descendants.pop(), "deletion.ts: expected descendants.pop()");
      if (child.nodeType === 1 && isBlock((child.tagName ?? "").toUpperCase())) return false;
      if (!options.offsets?.isEmbed?.(child)) descendants.push(...child.childNodes);
    }
    return true;
  };
  let join: { left: RichHtmlNode; right: RichHtmlNode; parent: RichHtmlNode } | null = null;
  if (boundaries.length) {
    const candidates = [...parents.keys()].filter(
      (node) => joinable.has(node.tagName ?? "") && leafBlock(node),
    );
    const blockAt = (offset: number) =>
      candidates.find((node) => {
        const span = requiredValue(map.spanOf(node), "deletion.ts: expected map.spanOf(node)");
        const contentEnd = node.childNodes.reduce(
          (end, child) => Math.max(end, map.spanOf(child)?.end ?? end),
          span.start,
        );
        return span.start <= offset && offset <= contentEnd;
      });
    const left = blockAt(from);
    const right =
      blockAt(to) ??
      (to === map.length ? candidates.find((node) => map.spanOf(node)?.end === to) : undefined);
    const a = left && parents.get(left),
      b = right && parents.get(right);
    const sameAttributes =
      left &&
      right &&
      Object.keys(left.attributes).length === Object.keys(right.attributes).length &&
      Object.entries(left.attributes).every(([key, value]) => right.attributes[key] === value);
    if (
      !left ||
      !right ||
      !a ||
      !b ||
      a.parent !== b.parent ||
      a.index > b.index ||
      left.tagName !== right.tagName ||
      left.namespace !== right.namespace ||
      !sameAttributes ||
      (left === right && selection.anchor === selection.focus) ||
      a.parent.childNodes
        .slice(a.index, b.index + 1)
        .some((node) => !joinable.has(node.tagName ?? "") || !leafBlock(node))
    )
      throw new Error("Rich deletion requires a structural block conversion");
    join = { left, right, parent: a.parent };
  }
  // The end affinity keeps a start at a synthetic LF inside the preceding
  // paragraph. Start affinity would select the block itself for removal.
  const replaced = replaceRichRange(
    root,
    { from, to },
    [],
    options.offsets,
    boundaries.some((boundary) => boundary.at === from) ? "end" : "start",
  );
  let nextRoot = replaced.root;
  let caret = replaced.caret;
  const changedBlocks = new Set([...touched].map((node) => replaced.copyOf(node)));
  if (join) {
    const left = replaced.copyOf(join.left),
      right = replaced.copyOf(join.right);
    const parent = replaced.copyOf(join.parent);
    if (!left || !parent || !parent.childNodes.includes(left))
      throw new Error("Rich deletion lost its surviving paragraph");
    if (right && right !== left && parent.childNodes.includes(right)) {
      const merged = { ...left, childNodes: [...left.childNodes, ...right.childNodes] };
      changedBlocks.add(merged);
      const merge = (node: RichHtmlNode): RichHtmlNode => {
        if (node === parent)
          return {
            ...node,
            childNodes: node.childNodes.flatMap((child) =>
              child === left ? [merged] : child === right ? [] : [child],
            ),
          };
        const children = node.childNodes.map(merge);
        return children.every((child, index) => child === node.childNodes[index])
          ? node
          : { ...node, childNodes: children };
      };
      nextRoot = merge(nextRoot);
    }
    caret = from;
  }
  // Empty leaf paragraphs need a line box for the caret, matching the existing
  // browser editor. Keep inline ancestry (and thus typing formatting) intact.
  const ensureCaretLine = (node: RichHtmlNode): RichHtmlNode => {
    const children = node.childNodes.map(ensureCaretLine);
    if (
      changedBlocks.has(node) &&
      buildOffsetMap({ ...node, childNodes: children }, options.offsets).length === 0
    ) {
      const br: RichHtmlNode = {
        nodeType: 1,
        tagName: "BR",
        namespace: "http://www.w3.org/1999/xhtml",
        attributes: {},
        childNodes: [],
      };
      const insert = (candidate: RichHtmlNode): RichHtmlNode => {
        const last = candidate.childNodes.at(-1);
        if (last?.nodeType === 1 && !options.offsets?.isEmbed?.(last))
          return {
            ...candidate,
            childNodes: [...candidate.childNodes.slice(0, -1), insert(last)],
          };
        return { ...candidate, childNodes: [...candidate.childNodes, br] };
      };
      return insert({ ...node, childNodes: children });
    }
    return { ...node, childNodes: children };
  };
  nextRoot = ensureCaretLine(nextRoot);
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
          to: root.childNodes.length,
          children: nextRoot.childNodes,
        },
      ],
      selection: { anchor: caret, focus: caret },
    },
    options,
  );
}
