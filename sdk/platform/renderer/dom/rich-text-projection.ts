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
  const fragment = document.createDocumentFragment();
  const nodes = new WeakMap<RichTextTreeNode, Node>();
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
    if (source.nodeType === 3) target = document.createTextNode(source.data ?? "");
    else if (source.nodeType === 8) target = document.createComment(source.data ?? "");
    else if (source.nodeType === 1 && source.tagName) {
      const namespace = source.namespace ?? htmlNamespace;
      const tag = namespace === htmlNamespace ? source.tagName.toLowerCase() : source.tagName;
      const element = document.createElementNS(namespace, tag);
      for (const [name, value] of Object.entries(source.attributes)) {
        const attributeNamespace = source.attributeNamespaces?.[name];
        if (attributeNamespace) element.setAttributeNS(attributeNamespace, name, value);
        else element.setAttribute(name, value);
      }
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
  return Object.freeze({
    install(host: Element): void {
      check();
      if (installed) throw new Error("Rich projection is already installed");
      host.replaceChildren(fragment);
      nodes.set(root, host);
      installed = true;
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
        if (!Number.isInteger(value.offset) || value.offset < 0 || value.offset > length)
          throw new Error("Rich selection boundary is invalid");
        return { node, offset: value.offset };
      };
      const anchor = point(value.anchor),
        focus = point(value.focus);
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    },
    nodeFor: (source: RichTextTreeNode) => nodes.get(source),
  });
}
