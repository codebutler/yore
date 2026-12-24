import { propertyAt } from "../../../std/record.ts";
import { itemAt } from "../../../std/array.ts";
import { applyRichTextColor } from "./rich-text-color.ts";
import { richTextColorAttribute } from "../rich-text-color-value.ts";
import { richTextCapacityDebug, richTextDebug } from "./rich-text-debug.ts";
import { BLOCK_TAGS } from "../../text-offsets.ts";
import {
  RICH_PARAGRAPH_EXCERPT,
  richParagraphCapacityNotice,
  richParagraphOverCapacity,
} from "../rich-paragraph-capacity.ts";
import { PAGE_VOCABULARY } from "../rich-page-vocabulary.ts";
import { admittedArtElement, admittedElement } from "../rich-text-admission.ts";
import { resolveRichTreePoint } from "../rich-text-selection.ts";
import { sameRichNode, sameRichTree } from "../rich-text-same.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../rich-text-contract.ts";

const htmlNamespace = "http://www.w3.org/1999/xhtml";
const svgNamespace = "http://www.w3.org/2000/svg";

export interface SelectionEndpoints {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

/** Resolve selection endpoints inside `host`, falling back to standard
 * `Selection.getComposedRanges` when a browser (Safari/WebKit) retargets
 * `anchorNode`/`focusNode` outside an enclosing shadow root. */
export function readSelectionEndpoints(
  selection: Selection,
  host: Node,
  shadowRoots: readonly ShadowRoot[] = [],
): SelectionEndpoints | null {
  if (
    selection.anchorNode &&
    selection.focusNode &&
    host.contains(selection.anchorNode) &&
    host.contains(selection.focusNode)
  ) {
    return {
      anchorNode: selection.anchorNode,
      anchorOffset: selection.anchorOffset,
      focusNode: selection.focusNode,
      focusOffset: selection.focusOffset,
    };
  }
  if (!shadowRoots.length || typeof selection.getComposedRanges !== "function") return null;
  const range = selection.getComposedRanges({ shadowRoots: [...shadowRoots] })[0];
  if (!range || !host.contains(range.startContainer) || !host.contains(range.endContainer))
    return null;
  return selection.direction === "backward"
    ? {
        anchorNode: range.endContainer,
        anchorOffset: range.endOffset,
        focusNode: range.startContainer,
        focusOffset: range.startOffset,
      }
    : {
        anchorNode: range.startContainer,
        anchorOffset: range.startOffset,
        focusNode: range.endContainer,
        focusOffset: range.endOffset,
      };
}

/** If a caret lands directly on a block-container root (e.g. Firefox's
 * `caretPositionFromPoint` on empty editor whitespace returning `(root, 0)` or
 * `Selection.modify` collapsing `select-all` to `(root, childNodes.length)`),
 * descend into the nearest child block so typing never creates a bare text
 * sibling alongside block elements. */
export function normalizeRootBlockHit(
  editor: Element,
  node: Node,
  offset: number,
  clientY?: number,
): { readonly node: Node; readonly offset: number } {
  if (node !== editor) return { node, offset };
  const children = [...editor.childNodes];
  const isBlockElement = (child: Node | undefined): child is Element =>
    child !== undefined && child.nodeType === 1 && BLOCK_TAGS.has((child as Element).tagName);
  if (!children.some(isBlockElement)) return { node, offset };

  let target: ChildNode | undefined;
  let toEnd = false;
  if (offset >= children.length) {
    target = children.at(-1);
    toEnd = true;
  } else {
    const lastBlock = [...children].reverse().find(isBlockElement);
    if (
      offset === 0 &&
      clientY !== undefined &&
      lastBlock &&
      lastBlock.getBoundingClientRect().bottom <= clientY
    ) {
      target = lastBlock;
      toEnd = true;
    } else {
      target = children[offset];
      if (!isBlockElement(target) && offset > 0 && isBlockElement(children[offset - 1])) {
        target = children[offset - 1];
        toEnd = true;
      }
    }
  }
  if (!isBlockElement(target)) return { node, offset };

  let current: Node = target;
  while (current.nodeType === 1) {
    const el = current as Element;
    if (el.tagName === "BR" || el.tagName === "HR" || el.tagName === "IMG") break;
    const kids = el.childNodes;
    if (!kids.length) return { node: el, offset: 0 };
    if (toEnd) {
      // Skip a trailing placeholder <br> so the caret sits before it.
      let lastIndex = kids.length - 1;
      if (
        lastIndex >= 0 &&
        kids[lastIndex]?.nodeType === 1 &&
        (kids[lastIndex] as Element).tagName === "BR"
      ) {
        if (lastIndex === 0) return { node: el, offset: 0 };
        lastIndex--;
      }
      const next = kids[lastIndex];
      if (!next) return { node: el, offset: 0 };
      if (next.nodeType === 3) return { node: next, offset: (next as Text).length };
      if (next.nodeType === 1 && (next as Element).tagName === "BR")
        return { node: el, offset: lastIndex };
      current = next;
    } else {
      const first = kids[0];
      if (!first) return { node: el, offset: 0 };
      if (first.nodeType === 3) return { node: first, offset: 0 };
      if (first.nodeType === 1 && (first as Element).tagName === "BR")
        return { node: el, offset: 0 };
      current = first;
    }
  }
  return { node: current, offset: 0 };
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}
/** 100K stayed within 11 ms per end insertion. At 250K/500K the synchronous
 * cost rose to 18/33 ms; at 1M/2M, edits had 61/123–134 ms main-thread tasks. */
export const DOM_RICH_PARAGRAPH_CAPACITY = 131_072;
/** An unbroken 131K line also made Chromium spend seconds in deferred raster
 * work, while a 4K line completed without a frame-clock stall in the control. */
export const DOM_RICH_UNBROKEN_CAPACITY = 4_096;

// Chromium wraps ideographs and these scripts without spaces. Counting them
// as one unbroken run would hide ordinary CJK and Thai paragraphs after 256
// units. Keep this conservative: the browser still owns the actual line wrap.
const lineBreakOpportunity =
  /[\s\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Carry the UTF-16 run across inline text nodes, yielding while scanning.
 * Once the limit is reached the caller can skip the rest of the paragraph. */
export async function measureRichUnbrokenRun(
  data: string,
  initialRun: number,
  yieldIfNeeded: () => Promise<void>,
): Promise<{ run: number; longRun: boolean }> {
  let run = initialRun;
  let lastYield = 0;
  for (let index = 0; index < data.length; ) {
    const codePoint = data.codePointAt(index);
    if (codePoint === undefined) throw new Error("Rich projection text has no code point");
    const width = codePoint > 0xffff ? 2 : 1;
    run = lineBreakOpportunity.test(String.fromCodePoint(codePoint)) ? 0 : run + width;
    index += width;
    if (richParagraphOverCapacity(run, DOM_RICH_UNBROKEN_CAPACITY)) return { run, longRun: true };
    if (index - lastYield >= 256) {
      await yieldIfNeeded();
      lastYield = index;
    }
  }
  return { run, longRun: false };
}

/** Whether the page may make this element. The codec has admitted the tree
 *  already; no parser stands between it and the page, so the list is asked
 *  once more where the elements are made. */
function isDocumentElement(node: RichTextTreeNode): boolean {
  const tag = node.tagName ?? "";
  return (node.namespace ?? htmlNamespace) === htmlNamespace
    ? tag !== "" && admittedElement(tag.toUpperCase(), PAGE_VOCABULARY) === "keep"
    : node.namespace === svgNamespace && admittedArtElement(tag);
}

/** Give the element the attributes that only say something. One that would
 *  act, or that the page has no form for, is left out: a document that cannot
 *  be shown whole is still shown. */
function setDocumentAttributes(element: Element, node: RichTextTreeNode): void {
  const unlessRefused = (name: string, set: () => void) => {
    try {
      set();
    } catch (error) {
      richTextDebug("projection:attribute-left-out", { name, error: String(error) });
    }
  };
  for (const [name, value] of Object.entries(node.attributes)) {
    if (/^(?:.*:)?on/isu.test(name)) continue;
    const namespace = node.attributeNamespaces?.[name];
    unlessRefused(name, () => {
      if (namespace) element.setAttributeNS(namespace, name, value);
      else element.setAttribute(name, value);
    });
  }
  unlessRefused(richTextColorAttribute, () => {
    applyRichTextColor(element);
  });
}

/** How many places away a child that stays is looked for. */
const NEIGHBOURS = 8;

/** The projection a host shows, as the next one reads it. */
export interface ShownRichText {
  readonly root: RichTextTreeNode;
  nodeFor(source: RichTextTreeNode): Node | undefined;
  /** What is shown of a text in a paragraph that is cut; undefined for all of it. */
  excerptOf(source: RichTextTreeNode): string | undefined;
  isCut(source: RichTextTreeNode): boolean;
}

/** Say on a paragraph that only its beginning is shown, or that all of it is. */
function markCut(element: Element, isCut: boolean): void {
  if (isCut) element.setAttribute("data-yore-rich-capacity", richParagraphCapacityNotice());
  else element.removeAttribute("data-yore-rich-capacity");
}

/** Make `children` what `parent` holds. Those it has already are in this order
 * and stay where they are; what comes in goes between them. */
function arrange(parent: Node, children: readonly Node[]): void {
  const staying = new Set(children);
  let at = parent.firstChild;
  const dropUntilStaying = () => {
    while (at && !staying.has(at)) {
      const next: ChildNode | null = at.nextSibling;
      parent.removeChild(at);
      at = next;
    }
  };
  for (const child of children) {
    dropUntilStaying();
    if (child === at) at = at.nextSibling;
    else parent.insertBefore(child, at);
  }
  dropUntilStaying();
}

interface Staying {
  readonly was: RichTextTreeNode;
  /** A paragraph that is the same in all of it. */
  readonly isWhole: boolean;
}

const isBlock = (node: RichTextTreeNode) =>
  node.nodeType === 1 && node.namespace === htmlNamespace && BLOCK_TAGS.has(node.tagName ?? "");

/** What stays: each node of the tree `root` beside the one of `shown` whose
 * place it takes. A whole paragraph that stays is neither measured nor made
 * again. */
async function findStaying(
  shown: RichTextTreeNode,
  root: RichTextTreeNode,
  yieldIfNeeded: () => Promise<void>,
): Promise<WeakMap<RichTextTreeNode, Staying>> {
  const staying = new WeakMap<RichTextTreeNode, Staying>();
  const comparing: [RichTextTreeNode, RichTextTreeNode][] = [[shown, root]];
  while (comparing.length) {
    const pair = comparing.pop();
    if (!pair) break;
    const was = pair[0].childNodes,
      now = pair[1].childNodes;
    // Returns whether the two are the same, and then takes the one for the other.
    const stays = (before: RichTextTreeNode, after: RichTextTreeNode): boolean => {
      if (!sameRichTree(before, after)) return false;
      // Text beside a paragraph's other text is cut together with it: only a
      // paragraph is known to be shown as before.
      const isWhole = isBlock(after);
      staying.set(after, { was: before, isWhole });
      if (!isWhole) comparing.push([before, after]);
      return true;
    };
    // The ends first: what comes in or goes between them may be long.
    let wasEnd = was.length,
      nowEnd = now.length;
    while (
      wasEnd > 0 &&
      nowEnd > 0 &&
      stays(requiredAt(was, wasEnd - 1, "Shown child"), requiredAt(now, nowEnd - 1, "Rich child"))
    ) {
      wasEnd--;
      nowEnd--;
      await yieldIfNeeded();
    }
    let from = 0,
      to = 0;
    while (from < wasEnd && to < nowEnd) {
      const before = requiredAt(was, from, "Shown child"),
        after = requiredAt(now, to, "Rich child");
      await yieldIfNeeded();
      if (stays(before, after)) {
        from++;
        to++;
        continue;
      }
      // One that went, or one that came in, puts the others beside a neighbour.
      let gone = 0,
        came = 0;
      for (let by = 1; by <= NEIGHBOURS && !gone && !came; by++) {
        const later = from + by < wasEnd ? was[from + by] : undefined;
        const next = to + by < nowEnd ? now[to + by] : undefined;
        if (next && sameRichTree(before, next)) came = by;
        else if (later && sameRichTree(later, after)) gone = by;
      }
      if (gone || came) {
        from += gone;
        to += came;
        continue;
      }
      from++;
      to++;
      if (before.templateContent || after.templateContent || !sameRichNode(before, after)) continue;
      if (after.nodeType === 1) comparing.push([before, after]);
      else if (after.nodeType !== 3) continue;
      staying.set(after, { was: before, isWhole: false });
    }
  }
  return staying;
}

interface PreparedRichText {
  readonly document: Document;
  readonly root: RichTextTreeNode;
  readonly signal: AbortSignal | undefined;
  /** The host, when it shows the page this one goes on from. */
  readonly mounted: Node | undefined;
  readonly fragment: DocumentFragment;
  readonly nodes: WeakMap<RichTextTreeNode, Node>;
  readonly sources: WeakMap<Node, RichTextTreeNode>;
  readonly parents: WeakMap<RichTextTreeNode, { parent: RichTextTreeNode; index: number }>;
  readonly displayedText: WeakMap<RichTextTreeNode, string>;
  readonly cappedText: WeakMap<RichTextTreeNode, { remaining: number }>;
  readonly cappedBlocks: WeakSet<RichTextTreeNode>;
  readonly cappedNodes: readonly { source: RichTextTreeNode; target: Text }[];
  readonly cappedParagraphCount: number;
  readonly capacityElements: readonly { source: RichTextTreeNode; target: Element }[];
  // What installing does to nodes that are shown now.
  readonly arranged: readonly { target: Node; children: Node[] }[];
  readonly retexted: readonly { target: Text; data: string }[];
  readonly recut: readonly { target: Element; isCut: boolean }[];
}

/** What is made, to show and to ask while it is shown. It lives as long as its
 * page, so it is made here, where nothing knows of the page before it: a
 * function keeps what the one around it was given, and each page would keep all
 * that came before. */
function preparedProjection({
  document,
  root,
  signal,
  mounted,
  fragment,
  nodes,
  sources,
  parents,
  displayedText,
  cappedText,
  cappedBlocks,
  cappedNodes,
  cappedParagraphCount,
  capacityElements,
  arranged,
  retexted,
  recut,
}: PreparedRichText) {
  const check = () => {
    signal?.throwIfAborted();
  };
  let installed = false;
  let echo: {
    anchorNode: Node | null;
    anchorOffset: number;
    focusNode: Node | null;
    focusOffset: number;
  } | null = null;
  const point = (node: Node, offset: number): RichTextTreePoint => {
    let source = sources.get(node);
    if (!source) throw new Error("Rich selection targets an unowned node");
    const path: number[] = [];
    const boundary = source;
    while (source !== root) {
      const entry = parents.get(source);
      if (!entry || nodes.get(entry.parent)?.childNodes[entry.index] !== nodes.get(source))
        throw new Error("Rich selection tree changed outside its owner");
      path.push(entry.index);
      source = entry.parent;
    }
    const result = { path: path.reverse(), offset };
    resolveRichTreePoint(root, result);
    if (
      (boundary.nodeType === 3 || boundary.nodeType === 8) &&
      node.nodeValue !== (displayedText.get(boundary) ?? boundary.data ?? "")
    )
      throw new Error("Rich selection text changed outside its owner");
    if (boundary.nodeType !== 3 && boundary.nodeType !== 8) {
      if (
        node.childNodes.length !== boundary.childNodes.length ||
        [offset - 1, offset].some(
          (index) =>
            index >= 0 &&
            index < boundary.childNodes.length &&
            node.childNodes[index] !==
              nodes.get(requiredAt(boundary.childNodes, index, "Rich source child")),
        )
      )
        throw new Error("Rich selection tree changed outside its owner");
    }
    return result;
  };
  return Object.freeze({
    install(host: Element): void {
      check();
      if (installed) throw new Error("Rich projection is already installed");
      if (mounted) {
        if (mounted !== host) throw new Error("Rich projection is over another host");
        for (const { target, data } of retexted) target.data = data;
        for (const { target, isCut } of recut) markCut(target, isCut);
        for (const { target, children } of arranged) arrange(target, children);
      } else host.replaceChildren(fragment);
      markCut(host, cappedBlocks.has(root));
      nodes.set(root, host);
      sources.set(host, root);
      installed = true;
    },
    /** Standalone export resolves live colours while the bounded projection is
     * mounted, then restores source text only after its clone is detached. */
    expandDetachedSource(): void {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      const host = nodes.get(root) as Element;
      if (host.isConnected) throw new Error("Rich export must detach before restoring source text");
      richTextCapacityDebug("export", { paragraphs: cappedParagraphCount });
      for (const { source, target } of cappedNodes) target.data = source.data ?? "";
      for (const { source, target } of capacityElements) {
        const original = propertyAt(source.attributes, "data-yore-rich-capacity");
        if (original === undefined) target.removeAttribute("data-yore-rich-capacity");
        else target.setAttribute("data-yore-rich-capacity", original);
      }
      host.removeAttribute("data-yore-rich-capacity");
    },
    caret(value: RichTextTreePoint): Range {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      const source = resolveRichTreePoint(root, value);
      const node = nodes.get(source);
      if (!node) throw new Error("Rich caret has no projected node");
      const range = document.createRange();
      range.setStart(
        node,
        node.nodeType === 3 && cappedText.has(source)
          ? Math.min(value.offset, (node as Text).length)
          : value.offset,
      );
      range.collapse(true);
      return range;
    },
    select(selection: Selection, value: RichTextTreeSelection): void {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      const point = (value: RichTextTreePoint) => {
        const source = resolveRichTreePoint(root, value);
        const node = nodes.get(source);
        if (!node || !node.isConnected) throw new Error("Rich selection node is not mounted");
        const length =
          node.nodeType === 3 || node.nodeType === 8
            ? (node as CharacterData).length
            : node.childNodes.length;
        const capacity = node.nodeType === 3 && cappedText.has(source) ? source.data : undefined;
        if (node.nodeType === 3 && cappedText.has(source) && capacity === undefined)
          throw new Error("Capped rich text node has no source data");
        if (
          !Number.isInteger(value.offset) ||
          value.offset < 0 ||
          value.offset > (capacity === undefined ? length : capacity.length)
        )
          throw new Error("Rich selection boundary is invalid");
        return { node, offset: Math.min(value.offset, length) };
      };
      const anchor = point(value.anchor),
        focus = point(value.focus);
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
      // Record actual browser endpoints, including grapheme/block normalization.
      echo = {
        anchorNode: selection.anchorNode,
        anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode,
        focusOffset: selection.focusOffset,
      };
    },
    /** Call on a user pointer/navigation intention before observing selection.
     * Otherwise repeated selectionchange echoes retain the worker's logical caret. */
    releaseSelectionEcho(): void {
      check();
      echo = null;
    },
    readSelection(
      selection: Selection,
      shadowRoots: readonly ShadowRoot[] = [],
    ):
      | { readonly type: "echo" | "outside" }
      | { readonly type: "selection"; readonly selection: RichTextTreeSelection } {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      const host = nodes.get(root);
      if (!host || !host.isConnected) throw new Error("Rich selection host is not mounted");
      const endpoints = readSelectionEndpoints(selection, host, shadowRoots);
      if (!endpoints) return { type: "outside" };

      const observed = {
        anchor: point(endpoints.anchorNode, endpoints.anchorOffset),
        focus: point(endpoints.focusNode, endpoints.focusOffset),
      };
      if (
        echo &&
        echo.anchorNode === endpoints.anchorNode &&
        echo.anchorOffset === endpoints.anchorOffset &&
        echo.focusNode === endpoints.focusNode &&
        echo.focusOffset === endpoints.focusOffset
      )
        return { type: "echo" };
      echo = null;
      return { type: "selection", selection: observed };
    },
    point(node: Node, offset: number): RichTextTreePoint {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      return point(node, offset);
    },
    root,
    nodeFor: (source: RichTextTreeNode) => nodes.get(source),
    excerptOf: (source: RichTextTreeNode) => displayedText.get(source),
    isCut: (source: RichTextTreeNode) => cappedBlocks.has(source),
  });
}

/** Prepare the worker's admitted tree without parsing HTML or modifying the
 * mounted host. The caller installs the fragment only if its owner/revision is
 * still current. Cancellation preserves its original reason. Large trees yield
 * between batches; a single DOM operation is not a hard frame-time guarantee.
 *
 * Over the projection its host shows (`shown`) only what differs is made:
 * paragraphs that stay keep their elements, and one with other text keeps its
 * element and gets the text. Installing it is the only change to the host. */
export async function buildRichTextProjection(
  document: Document,
  root: RichTextTreeNode,
  options: {
    readonly signal?: AbortSignal;
    readonly yieldTask?: () => Promise<void>;
    readonly shown?: ShownRichText;
  } = {},
) {
  const { signal, shown } = options;
  const check = () => {
    signal?.throwIfAborted();
  };
  check();
  if (root.nodeType !== 11) throw new Error("Rich projection requires a fragment root");
  const pause = options.yieldTask ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  let batch = 0;
  let started = performance.now();
  const yieldIfNeeded = async () => {
    if (++batch >= 256 || performance.now() - started >= 8) {
      await pause();
      check();
      batch = 0;
      started = performance.now();
    }
  };
  const staying = shown
    ? await findStaying(shown.root, root, yieldIfNeeded)
    : new WeakMap<RichTextTreeNode, Staying>();
  // Measure each inline paragraph from the admitted tree without copying its
  // text. A paragraph can span many inline nodes; limiting individual text
  // nodes would still let a single long paragraph reach browser layout.
  const cappedText = new WeakMap<RichTextTreeNode, { remaining: number }>();
  const cappedBlocks = new WeakSet<RichTextTreeNode>();
  type Paragraph = {
    block: RichTextTreeNode;
    length: number;
    run: number;
    longRun: boolean;
    textNodes: RichTextTreeNode[];
  };
  const closeParagraph = (paragraph: Paragraph) => {
    if (
      paragraph.longRun ||
      richParagraphOverCapacity(paragraph.length, DOM_RICH_PARAGRAPH_CAPACITY)
    ) {
      const cap = { remaining: RICH_PARAGRAPH_EXCERPT };
      for (const node of paragraph.textNodes) cappedText.set(node, cap);
      cappedBlocks.add(paragraph.block);
      richTextCapacityDebug("excerpt", {
        tag: paragraph.block.tagName ?? "fragment",
        length: paragraph.length,
      });
    }
    paragraph.length = 0;
    paragraph.run = 0;
    paragraph.longRun = false;
    paragraph.textNodes = [];
  };
  const first: Paragraph = { block: root, length: 0, run: 0, longRun: false, textNodes: [] };
  const measuring: {
    node: RichTextTreeNode;
    index: number;
    paragraph: Paragraph;
    closeOnExit: boolean;
  }[] = [{ node: root, index: 0, paragraph: first, closeOnExit: true }];
  while (measuring.length) {
    check();
    const frame = requiredAt(measuring, measuring.length - 1, "Rich measurement frame");
    const child = itemAt(frame.node.childNodes, frame.index++);
    if (!child) {
      if (frame.closeOnExit) closeParagraph(frame.paragraph);
      measuring.pop();
    } else if (isBlock(child)) {
      closeParagraph(frame.paragraph);
      if (staying.get(child)?.isWhole) continue;
      measuring.push({
        node: child,
        index: 0,
        paragraph: { block: child, length: 0, run: 0, longRun: false, textNodes: [] },
        closeOnExit: true,
      });
    } else if (child.nodeType === 3) {
      const paragraph = frame.paragraph;
      const data = child.data ?? "";
      paragraph.length += data.length;
      paragraph.textNodes.push(child);
      // Once either budget has been exceeded, later text needs only its
      // length and source node. A 10 MB paragraph never gets a 10 MB scan.
      if (!paragraph.longRun && paragraph.length < DOM_RICH_PARAGRAPH_CAPACITY) {
        const measured = await measureRichUnbrokenRun(data, paragraph.run, yieldIfNeeded);
        paragraph.run = measured.run;
        paragraph.longRun = measured.longRun;
      }
    } else if (child.nodeType === 1 && (child.tagName === "BR" || child.tagName === "WBR")) {
      frame.paragraph.run = 0;
    } else if (child.childNodes.length) {
      measuring.push({
        node: child,
        index: 0,
        paragraph: frame.paragraph,
        closeOnExit: false,
      });
    }
    await yieldIfNeeded();
  }
  const fragment = document.createDocumentFragment();
  const nodes = new WeakMap<RichTextTreeNode, Node>();
  const sources = new WeakMap<Node, RichTextTreeNode>();
  const parents = new WeakMap<RichTextTreeNode, { parent: RichTextTreeNode; index: number }>();
  const displayedText = new WeakMap<RichTextTreeNode, string>();
  const cappedNodes: { source: RichTextTreeNode; target: Text }[] = [];
  const capacityElements: { source: RichTextTreeNode; target: Element }[] = [];
  let cappedParagraphCount = 0;
  const mounted = shown?.nodeFor(shown.root);
  if (shown && !mounted) throw new Error("Rich projection has nothing shown to go on from");
  nodes.set(root, mounted ?? fragment);
  // What installing does to nodes that are shown now.
  const arranged: { target: Node; children: Node[] }[] = [];
  const retexted: { target: Text; data: string }[] = [];
  const recut: { target: Element; isCut: boolean }[] = [];
  type Frame = {
    source: RichTextTreeNode;
    target: Node;
    index: number;
    /** Of a node that is shown now: what it will hold. */
    children: Node[] | null;
  };
  const stack: Frame[] = [
    { source: root, target: mounted ?? fragment, index: 0, children: mounted ? [] : null },
  ];
  const own = (frame: Frame, source: RichTextTreeNode, target: Node) => {
    nodes.set(source, target);
    sources.set(target, source);
    parents.set(source, { parent: frame.source, index: frame.index - 1 });
  };
  const noteCapacity = (source: RichTextTreeNode, target: Element) => {
    if (
      propertyAt(source.attributes, "data-yore-rich-capacity") !== undefined ||
      cappedBlocks.has(source)
    )
      capacityElements.push({ source, target });
    if (cappedBlocks.has(source)) cappedParagraphCount++;
  };
  while (stack.length) {
    check();
    const frame = requiredAt(stack, stack.length - 1, "Rich projection frame");
    const source = itemAt(frame.source.childNodes, frame.index++);
    if (!source) {
      if (frame.children) arranged.push({ target: frame.target, children: frame.children });
      stack.pop();
      continue;
    }
    const stay = staying.get(source);
    const kept = stay && shown ? shown.nodeFor(stay.was) : undefined;
    let target: Node;
    if (stay && shown && kept && source.nodeType !== 3) {
      target = kept;
      own(frame, source, target);
      frame.children?.push(target);
      if (stay.isWhole) {
        // Nothing in it changes: only the tree its nodes stand for is another.
        const same: [RichTextTreeNode, RichTextTreeNode][] = [[stay.was, source]];
        while (same.length) {
          const pair = same.pop();
          if (!pair) break;
          const [was, now] = pair;
          const node = shown.nodeFor(was);
          if (!node) throw new Error("Rich projection lost a node it shows");
          if (now !== source) {
            nodes.set(now, node);
            sources.set(node, now);
          }
          const excerpt = shown.excerptOf(was);
          if (excerpt !== undefined) {
            cappedText.set(now, { remaining: 0 });
            displayedText.set(now, excerpt);
            cappedNodes.push({ source: now, target: node as Text });
          }
          if (node.nodeType === 1) {
            if (shown.isCut(was)) cappedBlocks.add(now);
            noteCapacity(now, node as Element);
            for (const [index, child] of now.childNodes.entries()) {
              parents.set(child, { parent: now, index });
              same.push([requiredAt(was.childNodes, index, "Shown child"), child]);
            }
          }
          await yieldIfNeeded();
        }
      } else if (target.nodeType === 1) {
        const element = target as Element;
        noteCapacity(source, element);
        if (shown.isCut(stay.was) !== cappedBlocks.has(source))
          recut.push({ target: element, isCut: cappedBlocks.has(source) });
        stack.push({ source, target, index: 0, children: [] });
      }
      await yieldIfNeeded();
      continue;
    }
    if (source.nodeType === 3) {
      const cap = cappedText.get(source);
      const data = source.data ?? "";
      const take = cap ? Math.min(data.length, cap.remaining) : data.length;
      let excerpt = cap ? data.slice(0, take) : data;
      if (cap) {
        // A UTF-16 excerpt must not end between a surrogate pair, including
        // a pair split across two adjacent admitted text nodes.
        if (take === cap.remaining && /[\uD800-\uDBFF]$/u.test(excerpt)) {
          excerpt = excerpt.slice(0, -1);
          cap.remaining = 0;
        } else cap.remaining -= excerpt.length;
        displayedText.set(source, excerpt);
      }
      if (kept) {
        target = kept;
        if ((kept as Text).data !== excerpt) retexted.push({ target: kept as Text, data: excerpt });
      } else target = document.createTextNode(excerpt);
      if (cap) cappedNodes.push({ source, target: target as Text });
    } else if (source.nodeType === 1 && source.tagName && isDocumentElement(source)) {
      const namespace = source.namespace ?? htmlNamespace;
      const tag = namespace === htmlNamespace ? source.tagName.toLowerCase() : source.tagName;
      const element = document.createElementNS(namespace, tag);
      setDocumentAttributes(element, source);
      // This projection-only attribute cannot be authored into a notice.
      noteCapacity(source, element);
      markCut(element, cappedBlocks.has(source));
      target = element;
      stack.push({ source, target, index: 0, children: null });
      // Anything else is left out. An empty comment holds its place, so the
      // positions of what stands beside it stay the tree's.
    } else target = document.createComment(source.nodeType === 8 ? (source.data ?? "") : "");
    own(frame, source, target);
    if (frame.children) frame.children.push(target);
    else frame.target.appendChild(target);
    await yieldIfNeeded();
  }
  check();
  return preparedProjection({
    document,
    root,
    signal,
    mounted,
    fragment,
    nodes,
    sources,
    parents,
    displayedText,
    cappedText,
    cappedBlocks,
    cappedNodes,
    cappedParagraphCount,
    capacityElements,
    arranged,
    retexted,
    recut,
  });
}
