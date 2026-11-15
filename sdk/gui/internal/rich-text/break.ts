import { requiredValue } from "../invariant.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richCaretPoint, richTreePoint } from "./selection.ts";
import { exitRichListItem } from "./list-exit.ts";
import { BLOCK_TAGS, buildOffsetMap } from "../../../platform/text-offsets.ts";
import { deleteRichDocument } from "./deletion.ts";
import { replaceRichRange } from "./range.ts";
import {
  transactRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { itemAt } from "../../../std/array.ts";

const namespace = "http://www.w3.org/1999/xhtml";
const lineBreak = (): RichHtmlNode => ({
  nodeType: 1,
  tagName: "BR",
  namespace,
  attributes: {},
  childNodes: [],
});
const splitBlocks = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** Enter and Shift+Enter produce one transaction, including deletion of a
 * selected range. Splitting copies inline ancestry, never flattened HTML. */
export function breakRichDocument(
  state: RichDocumentState,
  kind: string,
  options: RichDocumentOptions,
): RichDocumentState {
  if (kind !== "paragraph" && kind !== "line") throw new Error("Invalid rich break kind");
  const selected = state.current.selection;
  const base = selected.anchor === selected.focus ? state : deleteRichDocument(state, -1, options);
  const root = base.current.root;
  const at = base.current.selection.focus;
  const map = buildOffsetMap(root, options.offsets);
  let point = richCaretPoint(
    root,
    map,
    at,
    base.current.selection.bidi?.association,
    options.offsets,
  );
  if (base.current.treeSelection)
    point = {
      node: resolveRichTreePoint(root, base.current.treeSelection.focus),
      offset: base.current.treeSelection.focus.offset,
    };
  const parents = new Map<RichHtmlNode, { parent: RichHtmlNode; index: number }>();
  const stack = [root];
  while (stack.length) {
    const node = requiredValue(stack.pop(), "break.ts: expected stack.pop()");
    if (options.offsets?.isEmbed?.(node)) continue;
    node.childNodes.forEach((child, index) => {
      parents.set(child, { parent: node, index });
      stack.push(child);
    });
  }
  const isBlock = options.offsets?.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag));
  let block = point.node as RichHtmlNode;
  while (block !== root && !isBlock((block.tagName ?? "").toUpperCase())) {
    const entry = parents.get(block);
    if (!entry) throw new Error("Rich paragraph boundary is outside its owner");
    block = entry.parent;
  }
  if (block === root && point.node === root) {
    const child = itemAt(root.childNodes, point.offset);
    if (
      child &&
      splitBlocks.has(child.tagName ?? "") &&
      !buildOffsetMap(child, options.offsets).length
    ) {
      block = child;
      point = { node: child, offset: 0 };
    } else if (root.childNodes.some((node) => isBlock((node.tagName ?? "").toUpperCase()))) {
      throw new Error("Rich paragraph boundary requires a structural block conversion");
    }
  }
  const containingItem = parents.get(block)?.parent;
  if (
    kind === "paragraph" &&
    containingItem?.tagName === "LI" &&
    splitBlocks.has(block.tagName ?? "")
  )
    block = containingItem;
  const contentEnd = block.childNodes.reduce(
    (end, child) => Math.max(end, map.spanOf(child)?.end ?? end),
    map.spanOf(block)?.start ?? 0,
  );
  let nextRoot: RichHtmlNode;
  let caret: number;
  let nextCaretNode: RichHtmlNode | undefined;
  let treeSelection: RichDocumentState["current"]["treeSelection"];
  if (kind === "line" || block.tagName === "TD" || block.tagName === "TH") {
    const nodes = [lineBreak()];
    // A terminal BR alone does not paint the newly entered empty line. Keep a
    // second BR as its caret placeholder; an existing trailing BR already does.
    if (at >= contentEnd) nodes.push(lineBreak());
    const result = replaceRichRange(
      root,
      { from: at, to: at },
      nodes,
      options.offsets,
      "end",
      point,
    );
    if (!result.inserted) throw new Error("Rich line break lost its inserted boundary");
    nextRoot = result.root;
    caret = result.inserted.start + 1;
  } else if (
    block.tagName === "LI" &&
    map.text
      .slice(
        requiredValue(map.spanOf(block), "break.ts: expected map.spanOf(block)").start,
        contentEnd,
      )
      .replace(/\n/g, "") === ""
  ) {
    const exited = exitRichListItem(root, block, options.offsets);
    nextRoot = exited.root;
    caret = exited.caret;
    nextCaretNode = exited.caretTarget;
  } else {
    if (block !== root && !splitBlocks.has(block.tagName ?? ""))
      throw new Error("Rich paragraph break requires a structural block conversion");
    const meaningful = (node: RichHtmlNode): boolean =>
      node.nodeType === 3
        ? !!node.data
        : node.tagName === "BR" ||
          !!options.offsets?.isEmbed?.(node) ||
          node.childNodes.some(meaningful);
    const path: number[] = [];
    let node = point.node as RichHtmlNode;
    while (node !== block) {
      const entry = parents.get(node);
      if (!entry) throw new Error("Rich paragraph split lost its boundary");
      path.push(entry.index);
      node = entry.parent;
    }
    path.reverse();
    const split = (node: RichHtmlNode, depth: number): [RichHtmlNode, RichHtmlNode] => {
      let left: RichHtmlNode[], right: RichHtmlNode[];
      if (depth === path.length) {
        if (node.nodeType === 3)
          return [
            { ...node, data: (node.data ?? "").slice(0, point.offset) },
            { ...node, data: (node.data ?? "").slice(point.offset) },
          ];
        left = node.childNodes.slice(0, point.offset);
        right = node.childNodes.slice(point.offset);
      } else {
        const index = path[depth];
        const child = index === undefined ? undefined : node.childNodes[index];
        if (index === undefined || !child) throw new Error("Rich paragraph split path is invalid");
        const [a, b] = split(child, depth + 1);
        left = node.childNodes.slice(0, index);
        right = node.childNodes.slice(index + 1);
        if (meaningful(a) || !left.some(meaningful)) left.push(a);
        if (meaningful(b) || !right.some(meaningful)) right.unshift(b);
      }
      const { id: _id, ...withoutId } = node.attributes;
      const moveIdRight = node !== block && !left.some(meaningful) && right.some(meaningful);
      return [
        { ...node, attributes: moveIdRight ? withoutId : node.attributes, childNodes: left },
        { ...node, attributes: moveIdRight ? node.attributes : withoutId, childNodes: right },
      ];
    };
    let [left, right] = split(block, 0);
    const fill = (node: RichHtmlNode): RichHtmlNode => {
      if (meaningful(node)) return node;
      const last = node.childNodes.at(-1);
      if (last?.nodeType === 1)
        return { ...node, childNodes: [...node.childNodes.slice(0, -1), fill(last)] };
      return { ...node, childNodes: [...node.childNodes, lineBreak()] };
    };
    if (!meaningful(left)) left = { ...left, childNodes: [lineBreak()] };
    right = fill(right);
    if (/^H[1-6]$/.test(block.tagName ?? "") && at >= contentEnd)
      right = { ...right, tagName: "DIV" };
    let caretTarget = right;
    if (block === root) {
      // The browser's default paragraph separator is DIV for unwrapped text.
      // An empty document has two actual blocks; existing leading inline text
      // retains its original structure.
      const wrapper = (children: readonly RichHtmlNode[]): RichHtmlNode => ({
        nodeType: 1,
        tagName: "DIV",
        namespace,
        attributes: {},
        childNodes: children,
      });
      const hadContent = meaningful(block);
      if (hadContent && at === 0) {
        const before = wrapper(left.childNodes);
        nextRoot = { ...root, childNodes: [before, ...right.childNodes] };
        const firstRight = right.childNodes[0];
        if (!firstRight) throw new Error("Rich paragraph split produced no right-side content");
        caretTarget = firstRight;
      } else {
        const before = hadContent ? left.childNodes : [wrapper(left.childNodes)];
        right = wrapper(right.childNodes);
        caretTarget = right;
        nextRoot = { ...root, childNodes: [...before, right] };
      }
    } else {
      const entry = requiredValue(parents.get(block), "break.ts: expected parents.get(block)");
      const replace = (node: RichHtmlNode): RichHtmlNode =>
        node === entry.parent
          ? {
              ...node,
              childNodes: node.childNodes.flatMap((child) =>
                child === block ? [left, right] : [child],
              ),
            }
          : { ...node, childNodes: node.childNodes.map(replace) };
      nextRoot = replace(root);
    }
    const rightSpan = buildOffsetMap(nextRoot, options.offsets).spanOf(caretTarget);
    if (!rightSpan) throw new Error("Rich paragraph break lost its new block");
    caret = rightSpan.start;
    nextCaretNode = caretTarget;
  }
  if (nextCaretNode) {
    // A flat block start can also address the boundary before it. Retain an
    // insertion point inside its inline ancestry for the next typing command.
    let insertion = nextCaretNode;
    while (
      insertion.childNodes[0] &&
      (insertion.childNodes[0].nodeType === 3 ||
        (insertion.childNodes[0].nodeType === 1 &&
          insertion.childNodes[0].tagName !== "BR" &&
          !options.offsets?.isEmbed?.(insertion.childNodes[0])))
    )
      insertion = insertion.childNodes[0];
    const boundary = richTreePoint(nextRoot, insertion, 0);
    treeSelection = { anchor: boundary, focus: boundary };
  }
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: kind === "paragraph" ? "Paragraph" : "Line break",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: nextRoot.childNodes,
        },
      ],
      selection: { anchor: caret, focus: caret },
      treeSelection,
    },
    options,
  );
}
