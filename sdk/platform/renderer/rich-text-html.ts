import { richTextColorAttribute, decodeRichTextColor } from "./rich-text-color-value.ts";
import {
  parse,
  parseFragment,
  serialize,
  defaultTreeAdapter,
} from "../../../vendor/html-parser/html-parser.mjs";
import type { RichTextHtmlPolicy as RichHtmlPolicy } from "./rich-text-contract.ts";
import type { RichTextTreeNode as RichHtmlNode } from "./rich-text-contract.ts";
import type { RichTextVocabulary } from "./rich-page-vocabulary.ts";
import { isRichEmbed } from "./rich-text-embeds.ts";
import {
  admittedArtAttribute,
  admittedArtElement,
  admittedArtNamespace,
  admittedAttribute,
  admittedElement,
} from "./rich-text-admission.ts";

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
const svgNamespace = "http://www.w3.org/2000/svg";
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

/** The one thing a document holds that is not an element. */
const isText = (node: ParsedNode) => !node.tagName && node.nodeName === "#text";

/** Words that stand side by side as one text, as a parser reads them. */
function joinTexts(nodes: readonly ParsedNode[]): ParsedNode[] {
  const joined: ParsedNode[] = [];
  for (const node of nodes) {
    const before = joined.at(-1);
    if (before && isText(node) && isText(before))
      before.value = (before.value ?? "") + (node.value ?? "");
    else joined.push(node);
  }
  return joined;
}

/** `kept` as `parent`'s children. Where nothing went, nothing moves, so an
 *  edit's selection keeps its place. */
function keepChildren(parent: ParsedNode, kept: readonly ParsedNode[]): void {
  const nodes = parent.childNodes ?? [];
  if (kept.length === nodes.length && kept.every((node, i) => node === nodes[i])) return;
  parent.childNodes = joinTexts(kept);
  for (const node of parent.childNodes) node.parentNode = parent;
}

/** The words inside a node, comments and code aside. */
function wordsOf(node: ParsedNode): ParsedNode[] {
  if (isText(node)) return [node];
  if (/^(script|style|title|desc|metadata)$/iu.test(node.tagName ?? "")) return [];
  return (node.childNodes ?? []).flatMap(wordsOf);
}

/** Keep of a tree what a document may be made of (`rich-text-admission.ts`),
 *  in place. A tree that holds nothing else is left as it is. */
function admitVocabulary(root: ParsedNode, vocabulary: RichTextVocabulary): void {
  const attributes = (node: ParsedNode, admit: (name: string, value: string) => string | null) => {
    node.attrs = (node.attrs ?? []).flatMap((attribute) => {
      const value = admit(attributeName(attribute), attribute.value);
      if (value === null) return [];
      if (value !== attribute.value) attribute.value = value;
      return [attribute];
    });
  };
  const art = (node: ParsedNode): void => {
    attributes(node, (name, value) => admittedArtAttribute(name, value, vocabulary));
    node.attrs = node.attrs?.map((attribute) => {
      const qualified = attributeName(attribute);
      const namespace = admittedArtNamespace(qualified);
      if (attribute.namespace === namespace) return attribute;
      if (!namespace) return { name: qualified, value: attribute.value };
      const [prefix, name] = qualified.includes(":") ? qualified.split(":") : ["", qualified];
      return { name: name ?? qualified, value: attribute.value, prefix, namespace };
    });
    node.childNodes = (node.childNodes ?? []).filter((child) => {
      if (!child.tagName) return true;
      if (child.namespaceURI !== svgNamespace || !admittedArtElement(child.tagName)) return false;
      art(child);
      return true;
    });
  };
  const visit = (parent: ParsedNode): void => {
    const kept = (parent.childNodes ?? []).flatMap((node): ParsedNode[] => {
      if (!node.tagName) return [node];
      if (node.namespaceURI !== htmlNamespace) {
        const classes = (node.attrs ?? []).find((one) => attributeName(one) === "class")?.value;
        if (
          node.namespaceURI === svgNamespace &&
          isRichEmbed({ tagName: node.tagName, attributes: { class: classes ?? "" } })
        ) {
          art(node);
          return [node];
        }
        return wordsOf(node);
      }
      const tag = node.tagName.toUpperCase();
      const verdict = admittedElement(tag, vocabulary);
      if (verdict === "nothing") return [];
      visit(node);
      if (verdict === "contents") return node.childNodes ?? [];
      if (verdict === "block") {
        node.nodeName = node.tagName = "div";
        node.attrs = [];
        return [node];
      }
      // Under the name that is on the list, not the one it was found by.
      node.nodeName = node.tagName = tag.toLowerCase();
      node.attrs = (node.attrs ?? []).filter((attribute) => !attribute.namespace);
      attributes(node, (name, value) => admittedAttribute(tag, name, value, vocabulary));
      delete node.content;
      return [node];
    });
    keepChildren(parent, kept);
  };
  visit(root);
}

function admitParsedTree(root: ParsedNode, policy: RichHtmlPolicy) {
  const dropped = new Set(policy.dropTags.map((tag) => tag.toLowerCase()));
  const scrub = (parent: ParsedNode): void => {
    const kept = (parent.childNodes ?? []).filter((node) => {
      // A document is elements and text: no comments, no declarations.
      if (!node.tagName) return isText(node);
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
    keepChildren(parent, kept);
  };
  scrub(root);
  if (policy.vocabulary) admitVocabulary(root, policy.vocabulary);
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
    // Elements and text in a fragment. A comment, which an older tree may
    // still hold, is left out.
    if (parent ? node.nodeType !== 1 && node.nodeType !== 3 : node.nodeType !== 11)
      throw new Error("Unsupported rich HTML node");
    if (
      node.nodeType === 1 &&
      (!/^[a-zA-Z][^\s/<>]*$/u.test(node.tagName ?? "") || node.tagName?.includes("\0"))
    )
      throw new Error("Invalid rich HTML element name");
    const tag = node.namespace === htmlNamespace ? node.tagName?.toLowerCase() : node.tagName;
    const nodeName =
      node.nodeType === 3 ? "#text" : node.nodeType === 11 ? "#document-fragment" : tag;
    if (nodeName === undefined) throw new Error("Rich HTML element has no tag name");
    const result: ParsedNode = {
      nodeName,
      ...(parent ? { parentNode: parent } : {}),
    };
    if (node.nodeType === 3) result.value = node.data ?? "";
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
      const children = node.childNodes.filter((child) => child.nodeType !== 8);
      const lowered = children.map((child) => lower(child, result));
      result.childNodes = children.length === node.childNodes.length ? lowered : joinTexts(lowered);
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
