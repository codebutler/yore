import { richTextColorAttribute, decodeRichTextColor } from "./rich-text-color-value.ts";
import {
  parse,
  parseFragment,
  serialize,
  defaultTreeAdapter,
} from "../../../vendor/html-parser/html-parser.mjs";
import type { RichTextHtmlPolicy as RichHtmlPolicy } from "./rich-text-contract.ts";
import type { RichTextTreeNode as RichHtmlNode } from "./rich-text-contract.ts";

interface ParsedAttribute {
  name: string;
  value: string;
  prefix?: string;
  namespace?: string;
}
interface ParsedNode {
  nodeName: string;
  tagName?: string;
  namespaceURI?: string;
  value?: string;
  data?: string;
  attrs?: ParsedAttribute[];
  childNodes?: ParsedNode[];
  content?: ParsedNode;
  parentNode?: ParsedNode;
}
export type { RichTextHtmlPolicy as RichHtmlPolicy } from "./rich-text-contract.ts";
export type { RichTextTreeNode as RichHtmlNode } from "./rich-text-contract.ts";

const htmlNamespace = "http://www.w3.org/1999/xhtml";
const attributeName = (attribute: ParsedAttribute) =>
  attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name;

/** Shared HTML codec boundary. No DOM, input authority, or rendering. Every
 * ingress requires policy; parsing alone must never be mistaken for sanitizing. */
export function parseRichHtml(
  source: string,
  policy: RichHtmlPolicy,
  mode: "document-body" | "fragment" = "document-body",
) {
  // Existing Page imports use DOMParser(text/html).body, including head/body
  // routing and document parsing repair. Structural serialization instead needs
  // a fragment context so already-admitted body nodes stay in the body.
  let root: ParsedNode;
  if (mode === "fragment") {
    const context = defaultTreeAdapter.createElement("div", htmlNamespace, []);
    root = parseFragment(context, source, { scriptingEnabled: false }) as ParsedNode;
  } else {
    const document = parse(source, { scriptingEnabled: false }) as ParsedNode;
    const html = document.childNodes?.find((node) => node.tagName === "html");
    const body = html?.childNodes?.find((node) => node.tagName === "body");
    if (!body) throw new Error("HTML parser did not produce a document body");
    root = { nodeName: "#document-fragment", childNodes: body.childNodes ?? [] };
  }
  return admitParsedTree(root, policy);
}

function admitParsedTree(root: ParsedNode, policy: RichHtmlPolicy) {
  const dropped = new Set(policy.dropTags.map((tag) => tag.toLowerCase()));
  const scrub = (parent: ParsedNode): void => {
    parent.childNodes = (parent.childNodes ?? []).filter((node) => {
      if (!node.tagName) return true;
      const tag = node.tagName.toLowerCase();
      const attributes = node.attrs ?? [];
      if (
        dropped.has(tag) ||
        policy.dropElement?.(
          node.namespaceURI === htmlNamespace ? node.tagName.toUpperCase() : node.tagName,
          (name) =>
            attributes.find((attribute) => attributeName(attribute) === name)?.value ?? null,
        )
      )
        return false;
      node.attrs = attributes.filter((attribute) => {
        const name = attributeName(attribute).toLowerCase();
        if (policy.dropAttrPrefixes.some((prefix) => name.startsWith(prefix.toLowerCase())))
          return false;
        return !policy.urlAttrs.includes(name) || policy.allowUrl(name, attribute.value);
      });
      const encodedColor = node.attrs.find(
        (attribute) => attributeName(attribute) === richTextColorAttribute,
      );
      if (encodedColor) decodeRichTextColor(encodedColor.value);
      scrub(node);
      if (node.content) scrub(node.content);
      return true;
    });
  };
  scrub(root);
  const project = (node: ParsedNode): RichHtmlNode =>
    Object.freeze({
      nodeType:
        node.nodeName === "#text" ? 3 : node.tagName ? 1 : node.nodeName === "#comment" ? 8 : 11,
      data: node.value ?? node.data,
      tagName: node.namespaceURI === htmlNamespace ? node.tagName?.toUpperCase() : node.tagName,
      namespace: node.namespaceURI ?? null,
      attributes: Object.freeze(
        Object.fromEntries(
          (node.attrs ?? []).map((attribute) => [attributeName(attribute), attribute.value]),
        ),
      ),
      attributeNamespaces: Object.freeze(
        Object.fromEntries(
          (node.attrs ?? [])
            .filter(
              (attribute): attribute is typeof attribute & { namespace: string } =>
                !!attribute.namespace,
            )
            .map((attribute) => [attributeName(attribute), attribute.namespace]),
        ),
      ),
      childNodes: Object.freeze((node.childNodes ?? []).map(project)),
      ...(node.content ? { templateContent: project(node.content) } : {}),
    });
  return Object.freeze({ html: serialize(root, { scriptingEnabled: false }), root: project(root) });
}

/** Validate and lower structural nodes without a browser or parser repair. */
function lowerRichTree(root: RichHtmlNode): ParsedNode {
  const lower = (node: RichHtmlNode, parent?: ParsedNode): ParsedNode => {
    if (![1, 3, 8, 11].includes(node.nodeType)) throw new Error("Unsupported rich HTML node");
    if (
      node.nodeType === 1 &&
      (!node.tagName || /[\s/<>]/u.test(node.tagName) || node.tagName.includes("\0"))
    )
      throw new Error("Invalid rich HTML element name");
    const tag = node.namespace === htmlNamespace ? node.tagName?.toLowerCase() : node.tagName;
    const nodeName =
      node.nodeType === 3
        ? "#text"
        : node.nodeType === 8
          ? "#comment"
          : node.nodeType === 11
            ? "#document-fragment"
            : tag;
    if (nodeName === undefined) throw new Error("Rich HTML element has no tag name");
    const result: ParsedNode = {
      nodeName,
      ...(parent ? { parentNode: parent } : {}),
    };
    if (node.nodeType === 3) result.value = node.data ?? "";
    else if (node.nodeType === 8) result.data = node.data ?? "";
    else {
      if (node.nodeType === 1) {
        result.tagName = tag;
        result.namespaceURI = node.namespace ?? htmlNamespace;
        result.attrs = Object.entries(node.attributes).map(([qualified, value]) => {
          if (!qualified || /[\s/<>="']/u.test(qualified) || qualified.includes("\0"))
            throw new Error("Invalid rich HTML attribute name");
          const namespace = node.attributeNamespaces?.[qualified];
          const colon = namespace ? qualified.indexOf(":") : -1;
          return {
            name: colon < 0 ? qualified : qualified.slice(colon + 1),
            value,
            ...(namespace ? { namespace } : {}),
            ...(colon < 0 ? {} : { prefix: qualified.slice(0, colon) }),
          };
        });
      }
      result.childNodes = node.childNodes.map((child) => lower(child, result));
      if (node.templateContent) {
        if (node.templateContent.nodeType !== 11)
          throw new Error("Rich HTML template content requires a fragment");
        result.content = lower(node.templateContent);
      } else if (tag === "template" && result.namespaceURI === htmlNamespace) {
        result.content = { nodeName: "#document-fragment", childNodes: [] };
      }
    }
    return result;
  };
  if (root.nodeType !== 11) throw new Error("Rich HTML serialization requires a fragment root");
  return lower(root);
}

/** A fragment's children's HTML (an element's `innerHTML`). */
export function richInnerHtml(root: RichHtmlNode): string {
  if (root.nodeType !== 11) throw new Error("Rich HTML serialization requires a fragment root");
  return serialize(lowerRichTree(root), { scriptingEnabled: false });
}

/** One node's HTML, itself included (an element's `outerHTML`). */
export function richOuterHtml(node: RichHtmlNode): string {
  if (node.nodeType !== 1) return "";
  const fragment: RichHtmlNode = {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [node],
  };
  return serialize(lowerRichTree(fragment), { scriptingEnabled: false });
}

/** Explicit HTML round trip, including parser repair. Editing transactions use
 * admitRichHtmlTree instead so their live structural selections remain valid. */
export function serializeRichHtml(root: RichHtmlNode, policy: RichHtmlPolicy) {
  return parseRichHtml(
    serialize(lowerRichTree(root), { scriptingEnabled: false }),
    policy,
    "fragment",
  );
}

/** Admit a programmatically edited tree without importing its serialization.
 * DOM Range edits do not invoke the HTML parser: reparsing here would foster
 * table-adjacent text elsewhere and invalidate the live selection. Scrubbing
 * and projection are identical to HTML ingress; only parser repair is omitted. */
export function admitRichHtmlTree(root: RichHtmlNode, policy: RichHtmlPolicy) {
  return admitParsedTree(lowerRichTree(root), policy);
}
