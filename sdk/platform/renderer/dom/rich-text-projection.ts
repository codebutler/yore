import { applyRichTextColor } from "./rich-text-color.ts";
import { richTextCapacityDebug } from "./rich-text-debug.ts";
import { BLOCK_TAGS } from "../../text-offsets.ts";
import {
  RICH_PARAGRAPH_EXCERPT,
  richParagraphCapacityNotice,
  richParagraphOverCapacity,
} from "../rich-paragraph-capacity.ts";
import { resolveRichTreePoint } from "../rich-text-selection.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../rich-text-contract.ts";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

/** Prepare the worker's admitted tree without parsing HTML or modifying the
 * mounted host. The caller installs the fragment only if its owner/revision is
 * still current. Cancellation preserves its original reason. Large trees yield
 * between batches; a single DOM operation is not a hard frame-time guarantee. */
export async function buildRichTextProjection(
  document: Document,
  root: RichTextTreeNode,
  options: { readonly signal?: AbortSignal; readonly yieldTask?: () => Promise<void> } = {},
) {
  const check = () => {
    if (options.signal?.aborted) throw options.signal.reason;
  };
  check();
  if (root.nodeType !== 11) throw new Error("Rich projection requires a fragment root");
  // Measure each inline paragraph from the admitted tree without copying its
  // text. A paragraph can span many inline nodes; limiting individual text
  // nodes would still let a single long paragraph reach browser layout.
  const cappedText = new WeakMap<RichTextTreeNode, { remaining: number }>();
  const cappedBlocks = new WeakSet<RichTextTreeNode>();
  const isBlock = (node: RichTextTreeNode) =>
    node.nodeType === 1 && node.namespace === htmlNamespace && BLOCK_TAGS.has(node.tagName ?? "");
  const measureBlock = (block: RichTextTreeNode): void => {
    let length = 0;
    let textNodes: RichTextTreeNode[] = [];
    const closeParagraph = () => {
      if (richParagraphOverCapacity(length)) {
        const cap = { remaining: RICH_PARAGRAPH_EXCERPT };
        for (const node of textNodes) cappedText.set(node, cap);
        cappedBlocks.add(block);
        richTextCapacityDebug("excerpt", { tag: block.tagName ?? "fragment", length });
      }
      length = 0;
      textNodes = [];
    };
    const inline = (node: RichTextTreeNode): void => {
      if (isBlock(node)) {
        closeParagraph();
        measureBlock(node);
      } else if (node.nodeType === 3) {
        length += node.data?.length ?? 0;
        textNodes.push(node);
      } else for (const child of node.childNodes) inline(child);
    };
    for (const child of block.childNodes) inline(child);
    closeParagraph();
  };
  measureBlock(root);
  const fragment = document.createDocumentFragment();
  const nodes = new WeakMap<RichTextTreeNode, Node>();
  const sources = new WeakMap<Node, RichTextTreeNode>();
  const parents = new WeakMap<RichTextTreeNode, { parent: RichTextTreeNode; index: number }>();
  const displayedText = new WeakMap<RichTextTreeNode, string>();
  const cappedNodes: { source: RichTextTreeNode; target: Text }[] = [];
  const capacityElements: { source: RichTextTreeNode; target: Element }[] = [];
  let cappedParagraphCount = 0;
  nodes.set(root, fragment);
  const stack: { source: RichTextTreeNode; target: Node; index: number }[] = [
    { source: root, target: fragment, index: 0 },
  ];
  const pause = options.yieldTask ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  let batch = 0;
  let started = performance.now();
  while (stack.length) {
    check();
    const frame = stack[stack.length - 1];
    const source = frame.source.childNodes[frame.index++];
    if (!source) {
      stack.pop();
      continue;
    }
    let target: Node;
    if (source.nodeType === 3) {
      const cap = cappedText.get(source);
      const data = source.data ?? "";
      const shown = cap ? data.slice(0, Math.min(data.length, cap.remaining)) : data;
      if (cap) {
        cap.remaining -= shown.length;
        displayedText.set(source, shown);
      }
      target = document.createTextNode(shown);
      if (cap) cappedNodes.push({ source, target: target as Text });
    } else if (source.nodeType === 8) target = document.createComment(source.data ?? "");
    else if (source.nodeType === 1 && source.tagName) {
      const namespace = source.namespace ?? htmlNamespace;
      const tag = namespace === htmlNamespace ? source.tagName.toLowerCase() : source.tagName;
      const element = document.createElementNS(namespace, tag);
      for (const [name, value] of Object.entries(source.attributes)) {
        const attributeNamespace = source.attributeNamespaces?.[name];
        if (attributeNamespace) element.setAttributeNS(attributeNamespace, name, value);
        else element.setAttribute(name, value);
      }
      // This projection-only attribute cannot be authored into a notice.
      if (source.attributes["data-yore-rich-capacity"] !== undefined || cappedBlocks.has(source))
        capacityElements.push({ source, target: element });
      element.removeAttribute("data-yore-rich-capacity");
      if (cappedBlocks.has(source)) {
        element.setAttribute("data-yore-rich-capacity", richParagraphCapacityNotice());
        cappedParagraphCount++;
      }
      applyRichTextColor(element);
      target = element;
      if (namespace === htmlNamespace && tag === "template") {
        if (source.templateContent) {
          if (source.templateContent.nodeType !== 11)
            throw new Error("Invalid rich template content");
          const content = (element as HTMLTemplateElement).content;
          nodes.set(source.templateContent, content);
          stack.push({ source: source.templateContent, target: content, index: 0 });
        }
      } else stack.push({ source, target, index: 0 });
    } else throw new Error("Unsupported rich projection node");
    nodes.set(source, target);
    sources.set(target, source);
    parents.set(source, { parent: frame.source, index: frame.index - 1 });
    frame.target.appendChild(target);
    if (++batch >= 256 || performance.now() - started >= 8) {
      await pause();
      check();
      batch = 0;
      started = performance.now();
    }
  }
  check();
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
            node.childNodes[index] !== nodes.get(boundary.childNodes[index]),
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
      host.replaceChildren(fragment);
      if (cappedBlocks.has(root))
        host.setAttribute("data-yore-rich-capacity", richParagraphCapacityNotice());
      else host.removeAttribute("data-yore-rich-capacity");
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
        const original = source.attributes["data-yore-rich-capacity"];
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
        if (
          !Number.isInteger(value.offset) ||
          value.offset < 0 ||
          value.offset >
            (node.nodeType === 3 && cappedText.has(source) ? source.data!.length : length)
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
    ):
      | { readonly type: "echo" | "outside" }
      | { readonly type: "selection"; readonly selection: RichTextTreeSelection } {
      check();
      if (!installed) throw new Error("Rich projection is not installed");
      const host = nodes.get(root)!;
      if (!host.isConnected) throw new Error("Rich selection host is not mounted");
      if (
        !selection.anchorNode ||
        !selection.focusNode ||
        !host.contains(selection.anchorNode) ||
        !host.contains(selection.focusNode)
      )
        return { type: "outside" };

      const observed = {
        anchor: point(selection.anchorNode, selection.anchorOffset),
        focus: point(selection.focusNode, selection.focusOffset),
      };
      if (
        echo &&
        echo.anchorNode === selection.anchorNode &&
        echo.anchorOffset === selection.anchorOffset &&
        echo.focusNode === selection.focusNode &&
        echo.focusOffset === selection.focusOffset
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
    nodeFor: (source: RichTextTreeNode) => nodes.get(source),
  });
}
