import {
  parseFragment,
  serialize,
  defaultTreeAdapter,
} from "../../../../vendor/html-parser/html-parser.mjs";
import type { OffsetNode } from "../../../platform/text-offsets.ts";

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
}
export interface RichHtmlPolicy {
  readonly dropTags: readonly string[];
  readonly dropAttrPrefixes: readonly string[];
  readonly urlAttrs: readonly string[];
  allowUrl(attribute: string, url: string): boolean;
  dropElement?(tag: string, attribute: (name: string) => string | null): boolean;
}
export interface RichHtmlNode extends OffsetNode {
  readonly namespace: string | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly childNodes: readonly RichHtmlNode[];
}

const htmlNamespace = "http://www.w3.org/1999/xhtml";
const attributeName = (attribute: ParsedAttribute) =>
  attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name;

/** Shared HTML codec boundary. No DOM, input authority, or rendering. Every
 * ingress requires policy; parsing alone must never be mistaken for sanitizing. */
export function parseRichHtml(source: string, policy: RichHtmlPolicy) {
  const context = defaultTreeAdapter.createElement("div", htmlNamespace, []);
  const root = parseFragment(context, source) as ParsedNode;
  const dropped = new Set(policy.dropTags.map((tag) => tag.toLowerCase()));
  const scrub = (parent: ParsedNode): void => {
    parent.childNodes = (parent.childNodes ?? []).filter((node) => {
      if (!node.tagName) return true;
      const tag = node.tagName.toLowerCase();
      const attributes = node.attrs ?? [];
      if (
        dropped.has(tag) ||
        policy.dropElement?.(
          tag,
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
      childNodes: Object.freeze((node.childNodes ?? []).map(project)),
    });
  return Object.freeze({ html: serialize(root), root: project(root) });
}
