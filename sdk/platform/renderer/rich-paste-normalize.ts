import { propertyAt } from "../../std/record.ts";
// Foreign HTML pasted into a rich document, brought into the document's own
// vocabulary (`rich-page-vocabulary.ts`) before it is inserted, the same way
// for both renderers. What a word processor, a spreadsheet or a web page puts
// on the clipboard keeps what the document can say — bold, italic,
// underline, links, lists, headings, tables (merged cells included) and the
// colours — and loses what it cannot: classes, ids, foreign styles and tags.
// Pure: it runs on the shared codec's tree, after the import policy has
// already removed scripts, event handlers, unsafe links and foreign images.

import { parseRichHtml, richInnerHtml, type RichHtmlNode } from "./rich-text-html.ts";
import { parseRichStyle, type RichStyleDeclaration } from "./rich-text-style.ts";
import { isRichEmbed } from "./rich-text-embeds.ts";
import type { RichTextHtmlPolicy } from "./rich-text-contract.ts";
import type { RichTextVocabulary } from "./rich-page-vocabulary.ts";

const html = "http://www.w3.org/1999/xhtml";

/** Removed with everything inside: they carry no document text. */
const dropped = new Set([
  "HEAD",
  "TITLE",
  "NOSCRIPT",
  "TEMPLATE",
  "INPUT",
  "SELECT",
  "OPTION",
  "OPTGROUP",
  "DATALIST",
  "TEXTAREA",
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "SOURCE",
  "TRACK",
  "PICTURE",
  "MAP",
  "AREA",
  "IMG",
  "WBR",
  "COL",
  "COLGROUP",
  "RT",
  "RP",
]);

/** Block containers the vocabulary has no name for: a plain block. */
const blocks = new Set([
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "MAIN",
  "NAV",
  "ASIDE",
  "FIGURE",
  "FIGCAPTION",
  "ADDRESS",
  "DETAILS",
  "SUMMARY",
  "FIELDSET",
  "LEGEND",
  "FORM",
  "DL",
  "DT",
  "DD",
  "HGROUP",
  "SEARCH",
  "DIALOG",
  "CENTER",
]);

/** What the user agent's sheet gives an element, said in the vocabulary. */
const looks: Readonly<Record<string, { readonly tag: string; readonly style?: string }>> = {
  INS: { tag: "U" },
  DEL: { tag: "S" },
  VAR: { tag: "I" },
  CITE: { tag: "I" },
  DFN: { tag: "I" },
  CODE: { tag: "SPAN", style: "font-family: monospace" },
  KBD: { tag: "SPAN", style: "font-family: monospace" },
  SAMP: { tag: "SPAN", style: "font-family: monospace" },
  TT: { tag: "SPAN", style: "font-family: monospace" },
  MARK: { tag: "SPAN", style: "background-color: yellow; color: black" },
  MENU: { tag: "UL" },
  ADDRESS: { tag: "DIV", style: "font-style: italic" },
  DD: { tag: "DIV", style: "margin-left: 40px" },
  CENTER: { tag: "DIV", style: "text-align: center" },
};

/** A margin or font length the layout resolves: a non-negative number with
 *  a unit it knows, or a keyword. */
const lengthOk = (value: string) =>
  value
    .trim()
    .split(/\s+/u)
    .every((part) => /^(0|auto|\d*\.?\d+(px|pt|em|rem|%)?)$/u.test(part));

function element(
  tagName: string,
  attributes: Record<string, string>,
  childNodes: readonly RichHtmlNode[],
): RichHtmlNode {
  return { nodeType: 1, tagName, namespace: html, attributes, childNodes };
}

function text(data: string): RichHtmlNode {
  return { nodeType: 3, data, namespace: null, attributes: {}, childNodes: [] };
}

/** The declarations the vocabulary keeps, written back as a style; the
 *  style as written when it keeps them all. */
function keptStyle(source: string, vocabulary: RichTextVocabulary): string {
  const declarations: readonly RichStyleDeclaration[] = parseRichStyle(source);
  const kept = declarations.filter(
    (declaration) =>
      declaration.validity === "valid" &&
      vocabulary.properties.has(declaration.property) &&
      (!declaration.property.startsWith("margin") || lengthOk(declaration.value)),
  );
  if (kept.length === declarations.length) return source;
  return kept
    .map(
      (declaration) =>
        `${declaration.property}: ${declaration.value}${declaration.important ? " !important" : ""}`,
    )
    .join("; ");
}

function keptAttributes(
  tagName: string,
  attributes: Readonly<Record<string, string>>,
  vocabulary: RichTextVocabulary,
  extraStyle?: string,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "style" || !vocabulary.attributes.has(name)) continue;
    if (name === "colspan" || name === "rowspan") {
      const count = Number.parseInt(value, 10);
      if ((tagName === "TD" || tagName === "TH") && count > 1) kept[name] = String(count);
      continue;
    }
    if (name === "href" && tagName !== "A") continue;
    kept[name] = value;
  }
  const style = [extraStyle, attributes.style ? keptStyle(attributes.style, vocabulary) : ""]
    .filter(Boolean)
    .join("; ");
  if (style && vocabulary.attributes.has("style")) kept.style = style;
  return kept;
}

/** A style's `vertical-align: super | sub`, as the element that means it. */
function scriptOf(style: string | undefined): "SUP" | "SUB" | null {
  if (!style) return null;
  for (const declaration of parseRichStyle(style))
    if (declaration.property === "vertical-align" && declaration.validity === "valid") {
      const value = declaration.value.trim().toLowerCase();
      if (value === "super") return "SUP";
      if (value === "sub") return "SUB";
    }
  return null;
}

function normalizeNodes(
  nodes: readonly RichHtmlNode[],
  vocabulary: RichTextVocabulary,
): RichHtmlNode[] {
  return nodes.flatMap((node) => normalizeNode(node, vocabulary));
}

function normalizeNode(node: RichHtmlNode, vocabulary: RichTextVocabulary): RichHtmlNode[] {
  if (node.nodeType === 3) return [node];
  if (node.nodeType !== 1) return [];
  if (isRichEmbed(node)) return [node];
  if (node.namespace !== html) return [];
  const tag = node.tagName ?? "";
  if (dropped.has(tag)) return [];
  if (tag === "TABLE") return normalizeTable(node, vocabulary);
  let children = normalizeNodes(node.childNodes, vocabulary);
  if (tag === "Q") children = [text("“"), ...children, text("”")];
  const look = propertyAt(looks, tag);
  const name = look?.tag ?? (vocabulary.tags.has(tag) ? tag : blocks.has(tag) ? "DIV" : null);
  // An element the vocabulary has no word for and the user agent gives no
  // look: its contents stand in its place.
  if (!name) return children;
  const kept = element(
    name,
    keptAttributes(name, node.attributes, vocabulary, look?.style),
    children,
  );
  const script = scriptOf(node.attributes.style);
  return [script && name === "SPAN" ? element(script, {}, [kept]) : kept];
}

/** A table keeps its rows and cells; its caption becomes a paragraph before
 *  it (the layout has no caption box) and its column groups go. */
function normalizeTable(node: RichHtmlNode, vocabulary: RichTextVocabulary): RichHtmlNode[] {
  const captions: RichHtmlNode[] = [];
  const parts = node.childNodes.flatMap((child) => {
    if (child.nodeType === 1 && child.tagName === "CAPTION") {
      captions.push(element("P", {}, normalizeNodes(child.childNodes, vocabulary)));
      return [];
    }
    return normalizeNode(child, vocabulary);
  });
  return [
    ...captions,
    element("TABLE", keptAttributes("TABLE", node.attributes, vocabulary), parts),
  ];
}

/** `source` as the document's vocabulary says it. HTML already in the
 *  vocabulary comes back as it was, attribute for attribute. */
export function normalizeRichPasteHtml(
  source: string,
  policy: RichTextHtmlPolicy,
  vocabulary: RichTextVocabulary,
): string {
  const { root } = parseRichHtml(source, policy);
  return richInnerHtml({ ...root, childNodes: normalizeNodes(root.childNodes, vocabulary) });
}
