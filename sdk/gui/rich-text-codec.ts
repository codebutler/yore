/** Renderer-neutral rich-text document codec. Historical HTML Page bodies
 * remain readable alongside the versioned tree format. */
import type {
  RichTextHtmlPolicy,
  RichTextTreeNode,
} from "../platform/renderer/rich-text-contract.ts";
export type {
  RichTextChange,
  RichTextEdit,
  RichTextHistory,
  RichTextHistoryOwner,
  RichTextHistoryStep,
  RichTextHtmlPolicy,
  RichTextReceipt,
  RichTextState,
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "../platform/renderer/rich-text-contract.ts";
export { RICH_TEXT_TREE_HEADER } from "../platform/page-text.ts";
/** Makes one edit in a tree, as the editor does. */
export { editRichTree } from "./internal/rich-text/change.ts";
import { RICH_TEXT_TREE_HEADER as HEADER } from "../platform/page-text.ts";
import { admitRichHtmlTree, parseRichHtml } from "../platform/renderer/rich-text-html.ts";
import { wordProcessorPolicy } from "../platform/renderer/rich-text-policy.ts";

export {
  admitRichHtmlTree,
  richInnerHtml,
  richOuterHtml,
} from "../platform/renderer/rich-text-html.ts";
export { compactRichTree, wholeRichText } from "../platform/renderer/rich-text-compact.ts";

/** Public document policy for Page and other word-processing consumers. */
export const richTextDocumentPolicy = wordProcessorPolicy;

const FORMAT = "yore.rich-text-tree";
const VERSION = 1;
const MAX_DEPTH = 256;
const MAX_NODES = 100_000;

export type RichTextDocumentSource = "legacy-html" | "tree-v1";

export interface DecodedRichTextDocument {
  readonly source: RichTextDocumentSource;
  /** The admitted, immutable tree. No renderer-owned nodes cross this seam. */
  readonly root: RichTextTreeNode;
  /** HTML for current readers while they migrate to tree admission. */
  readonly html: string;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw new Error(`Invalid rich-text ${label}`);
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new Error(`Unexpected rich-text ${label} field: ${key}`);
}

function strings(value: unknown, label: string): Readonly<Record<string, string>> {
  const entries = Object.entries(object(value, label));
  for (const [name, text] of entries)
    if (typeof text !== "string") throw new Error(`Invalid rich-text ${label}: ${name}`);
  return Object.freeze(Object.fromEntries(entries) as Record<string, string>);
}

/** Validate a JSON tree before policy admission or serialization. This also
 * bounds nesting and node count for untrusted input and rejects extra fields
 * that would otherwise be silently lost on a future write. */
export function checkedRichTextTree(value: unknown): RichTextTreeNode {
  let count = 0;
  const active = new WeakSet();
  const read = (candidate: unknown, depth: number): RichTextTreeNode => {
    if (depth > MAX_DEPTH || ++count > MAX_NODES)
      throw Object.assign(new Error("The document is too large"), { code: "EFBIG" });
    const node = object(candidate, "node");
    if (active.has(node)) throw new Error("Rich-text tree contains a cycle");
    active.add(node);
    fields(
      node,
      [
        "nodeType",
        "data",
        "tagName",
        "namespace",
        "attributes",
        "childNodes",
        "attributeNamespaces",
        "templateContent",
      ],
      "node",
    );
    const { nodeType, tagName, data, namespace, childNodes } = node;
    if (![1, 3, 8, 11].includes(nodeType as number)) throw new Error("Invalid rich-text node type");
    if (namespace !== null && typeof namespace !== "string")
      throw new Error("Invalid rich-text namespace");
    if (!Array.isArray(childNodes)) throw new Error("Invalid rich-text children");
    const attributes = strings(node.attributes, "attributes");
    const attributeNamespaces =
      node.attributeNamespaces === undefined
        ? undefined
        : strings(node.attributeNamespaces, "attribute namespaces");
    if (attributeNamespaces)
      for (const [name, uri] of Object.entries(attributeNamespaces)) {
        if (!Object.hasOwn(attributes, name))
          throw new Error(`Orphan rich-text attribute namespace: ${name}`);
        if (!uri) throw new Error(`Invalid rich-text attribute namespace: ${name}`);
      }
    if (nodeType === 1) {
      if (typeof tagName !== "string" || !tagName || data !== undefined)
        throw new Error("Invalid rich-text element");
      if (!namespace) throw new Error("Invalid rich-text element namespace");
    } else if (
      namespace !== null ||
      tagName !== undefined ||
      (nodeType === 3 || nodeType === 8 ? typeof data !== "string" : data !== undefined)
    ) {
      throw new Error("Invalid rich-text text or fragment node");
    }
    if (nodeType !== 1 && Object.keys(attributes).length)
      throw new Error("Rich-text non-element has attributes");
    if ((nodeType === 3 || nodeType === 8) && childNodes.length)
      throw new Error("Rich-text text or comment has children");
    if (
      node.templateContent !== undefined &&
      (nodeType !== 1 || tagName !== "TEMPLATE" || namespace !== "http://www.w3.org/1999/xhtml")
    )
      throw new Error("Rich-text template content requires an HTML template");
    if (node.templateContent !== undefined && childNodes.length)
      throw new Error("Rich-text template cannot have structural children");
    const children = Object.freeze(childNodes.map((child) => read(child, depth + 1)));
    const templateContent =
      node.templateContent === undefined ? undefined : read(node.templateContent, depth + 1);
    if (templateContent && templateContent.nodeType !== 11)
      throw new Error("Rich-text template content requires a fragment");
    active.delete(node);
    return Object.freeze({
      nodeType: nodeType as number,
      namespace: namespace,
      attributes,
      childNodes: children,
      ...(data === undefined ? {} : { data: data as string }),
      ...(tagName === undefined ? {} : { tagName: tagName }),
      ...(attributeNamespaces === undefined ? {} : { attributeNamespaces }),
      ...(templateContent === undefined ? {} : { templateContent }),
    });
  };
  const root = read(value, 0);
  if (root.nodeType !== 11) throw new Error("Rich-text document root must be a fragment");
  return root;
}

/** Persist a confirmed tree in a versioned format. Policy admission still
 * runs here so untrusted programmatic nodes cannot bypass the HTML boundary. */
export function encodeRichTextDocument(root: RichTextTreeNode, policy: RichTextHtmlPolicy): string {
  const admitted = admitRichHtmlTree(checkedRichTextTree(root), policy);
  return HEADER + JSON.stringify({ format: FORMAT, version: VERSION, root: admitted.root });
}

/** Import both the new tree format and historical HTML Page bodies. Decoding
 * never rewrites a legacy file; the caller owns its save baseline. */
export function decodeRichTextDocument(
  source: string,
  policy: RichTextHtmlPolicy,
): DecodedRichTextDocument {
  if (!source.startsWith(HEADER)) {
    const admitted = parseRichHtml(source, policy);
    return Object.freeze({ source: "legacy-html", ...admitted });
  }
  const record = object(JSON.parse(source.slice(HEADER.length)) as unknown, "document record");
  fields(record, ["format", "version", "root"], "document record");
  if (record.format !== FORMAT) throw new Error("Unknown rich-text document format");
  if (record.version !== VERSION)
    throw new Error(`Unsupported rich-text document version: ${String(record.version)}`);
  const admitted = admitRichHtmlTree(checkedRichTextTree(record.root), policy);
  return Object.freeze({ source: "tree-v1", ...admitted });
}
