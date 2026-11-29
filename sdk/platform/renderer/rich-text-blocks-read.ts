import { itemAt } from "../../std/array.ts";
import { propertyAt } from "../../std/record.ts";
// Rich text → styled blocks: what `RichTextEditor.getDocument` reads, from the
// shared document tree rather than a live DOM, so both renderers read a document the same
// way. It reads the markup the editor's own commands write (b, i, u, s, sup,
// sub, code, a, coloured spans) into closed StyledTextState ranges; the write
// half is `dom/rich-text-document.ts`. Pure: no DOM, loads headless.

import type { RichTextBlock, RichTextTreeNode } from "./rich-text-contract.ts";
import { richCssColor } from "./rich-css-color.ts";
import { decodeRichTextColor, richTextColorAttribute } from "./rich-text-color-value.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";
import type {
  StyledTextState,
  TextLinkState,
  TextRangeFormat,
  TextRangeState,
  ThemeColor,
} from "./types.ts";

/** A colour the editor wrote back into a closed paint: a theme token
 *  (`rgb(var(--c-accent) / 0.5)`, `var(--bg-window)`) or any concrete CSS
 *  colour (hex, `rgb()`, a name). */
export function parseColor(css: string): ThemeColor | null {
  const value = css.trim();
  const token = /^rgb\(var\(--c-([a-z]+)\)\s*(?:\/\s*([\d.]+))?\)$/.exec(value);
  if (token) {
    const capturedName = token[1];
    if (capturedName === undefined) return null;
    const name = capturedName === "fg" ? "foreground" : capturedName;
    if (
      ["accent", "foreground", "background", "warning", "success", "danger", "share"].includes(name)
    )
      return {
        token: name as "accent",
        opacity: itemAt(token, 2) === undefined ? 1 : Number(token[2]),
      };
  }
  const surface = /^var\(--bg-(window|button|input)\)$/.exec(value);
  if (surface) return { token: surface[1] as "window" };
  try {
    const { rgb, opacity } = richCssColor(value);
    return { rgb: [rgb[0], rgb[1], rgb[2]], opacity };
  } catch {
    return null;
  }
}

const INLINE_TAGS = new Set([
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "DEL",
  "SUP",
  "SUB",
  "CODE",
  "A",
  "SPAN",
  "FONT",
  "BR",
  "SMALL",
  "MARK",
]);

// An HTML element, as the browser's `instanceof HTMLElement`: its tagName is
// upper case. Embedded art (an `svg`, a `textPath`) keeps its case and is not
// read: its text is a picture, not the document's.
const isElement = (node: RichTextTreeNode) =>
  node.nodeType === 1 && !!node.tagName && node.tagName === node.tagName.toUpperCase();
const tagOf = (node: RichTextTreeNode) => node.tagName ?? "";
const childrenOf = (node: RichTextTreeNode) =>
  node.childNodes.filter((child) => child.nodeType === 1);
const textOf = (node: RichTextTreeNode): string =>
  node.nodeType === 3 ? (node.data ?? "") : node.childNodes.map(textOf).join("");

/** One inline style property's authored value, or null (absent, or reset by
 *  a shorthand the reader does not expand). */
function styleValue(node: RichTextTreeNode, property: string, shorthands: string[] = []) {
  const specified = richSpecifiedValue(
    parseRichStyle(propertyAt(node.attributes, "style") ?? ""),
    property,
    shorthands,
  );
  if (specified.kind === "absent") return null;
  if (specified.kind === "unresolved" && specified.reason === "shorthand") return null;
  return specified.declaration.value.trim();
}

function sameFormat(a: TextRangeFormat, b: TextRangeFormat): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Styled text from inline markup. */
export function readRichInline(nodes: Iterable<RichTextTreeNode>): StyledTextState {
  let text = "";
  const ranges: TextRangeState[] = [];
  const links: TextLinkState[] = [];
  const linkIndex = new Map<string, number>();
  const walk = (node: RichTextTreeNode, format: TextRangeFormat, link: number | undefined) => {
    if (node.nodeType === 3) {
      const value = (node.data ?? "").replace(/\s+/g, " ");
      if (!value) return;
      const start = text.length;
      text += value;
      if (Object.keys(format).length === 0 && link === undefined) return;
      const last = ranges.at(-1);
      if (last && last.end === start && last.link === link && sameFormat(last.format, format))
        ranges[ranges.length - 1] = { ...last, end: text.length };
      else
        ranges.push({ start, end: text.length, format, ...(link !== undefined ? { link } : {}) });
      return;
    }
    if (!isElement(node)) return;
    const tag = tagOf(node);
    if (tag === "BR") {
      text += "\n";
      return;
    }
    let next: TextRangeFormat = format;
    let nextLink = link;
    if (tag === "B" || tag === "STRONG") next = { ...next, weight: "bold" };
    if (tag === "I" || tag === "EM") next = { ...next, italic: true, fontStyle: undefined };
    if (tag === "U") next = { ...next, underline: true };
    if (tag === "S" || tag === "STRIKE" || tag === "DEL") next = { ...next, strike: true };
    if (tag === "SUP") next = { ...next, baseline: "super" };
    if (tag === "SUB") next = { ...next, baseline: "sub" };
    if (tag === "CODE") next = { ...next, family: "code" };
    // The document's own colour (`data-yore-text-color`) wins; the browser's
    // projection writes the same colour as an inline style.
    const encoded = propertyAt(node.attributes, richTextColorAttribute);
    const color = propertyAt(node.attributes, "color") ?? styleValue(node, "color");
    const foreground =
      encoded !== undefined ? decodeRichTextColor(encoded) : color ? parseColor(color) : null;
    if (foreground) next = { ...next, foreground };
    const backgroundValue = styleValue(node, "background-color", ["background"]);
    const background = backgroundValue ? parseColor(backgroundValue) : null;
    if (background) next = { ...next, background };
    const weight = styleValue(node, "font-weight", ["font"]);
    if (weight === "bold" || weight === "normal") next = { ...next, weight };
    else if (
      weight &&
      Number.isFinite(Number(weight)) &&
      Number(weight) >= 1 &&
      Number(weight) <= 1000
    )
      next = { ...next, weight: Number(weight) };
    const fontStyle = styleValue(node, "font-style", ["font"]);
    if (fontStyle === "normal" || fontStyle === "italic" || fontStyle === "oblique")
      next = { ...next, fontStyle };
    const scale = /^([\d.]+)em$/.exec(styleValue(node, "font-size", ["font"]) ?? "");
    if (scale) next = { ...next, scale: Number(scale[1]) };
    if (tag === "A") {
      const href = propertyAt(node.attributes, "href");
      if (href) {
        let index = linkIndex.get(href);
        if (index === undefined) {
          index = links.length;
          linkIndex.set(href, index);
          links.push({ href });
        }
        nextLink = index;
      }
    }
    for (const child of node.childNodes) walk(child, next, nextLink);
  };
  for (const node of nodes) walk(node, {}, undefined);
  // Trim the edges like a block does; ranges shift with the leading cut.
  const lead = text.length - text.trimStart().length;
  const trimmed = text.trim();
  return {
    text: trimmed,
    ranges: ranges
      .map((range) => ({
        ...range,
        start: Math.max(0, range.start - lead),
        end: Math.min(trimmed.length, range.end - lead),
      }))
      .filter((range) => range.end > range.start),
    links,
  };
}

/** Every descendant element, in document order. */
function* descendants(node: RichTextTreeNode): Generator<RichTextTreeNode> {
  for (const child of childrenOf(node)) {
    yield child;
    yield* descendants(child);
  }
}

/** Blocks from an editor's content nodes (or any element's children). */
export function readRichDocument(nodes: readonly RichTextTreeNode[]): RichTextBlock[] {
  const out: RichTextBlock[] = [];
  let pending: RichTextTreeNode[] = [];
  const flush = () => {
    if (!pending.length) return;
    const text = readRichInline(pending);
    pending = [];
    if (text.text) out.push({ kind: "paragraph", text });
  };
  for (const node of nodes) {
    if (!isElement(node) || INLINE_TAGS.has(tagOf(node))) {
      pending.push(node);
      continue;
    }
    flush();
    const tag = tagOf(node);
    const heading = /^H([1-6])$/.exec(tag);
    if (heading) {
      out.push({
        kind: "heading",
        level: Number(heading[1]) as 1 | 2 | 3 | 4 | 5 | 6,
        text: readRichInline(node.childNodes),
      });
    } else if (tag === "UL" || tag === "OL") {
      out.push({
        kind: "list",
        ordered: tag === "OL",
        items: childrenOf(node)
          .filter((child) => tagOf(child) === "LI")
          .map((li) => readRichDocument(li.childNodes)),
      });
    } else if (tag === "BLOCKQUOTE") {
      out.push({ kind: "quote", blocks: readRichDocument(node.childNodes) });
    } else if (tag === "PRE") {
      out.push({ kind: "code", text: textOf(node) });
    } else if (tag === "HR") {
      out.push({ kind: "rule" });
    } else if (tag === "TABLE") {
      const all = [...descendants(node)];
      const rows = all
        .filter((child) => tagOf(child) === "TR")
        .map((tr) => childrenOf(tr).map((cell) => readRichInline(cell.childNodes)));
      const hasHead = all.some((child) => ["THEAD", "TH"].includes(tagOf(child)));
      out.push({
        kind: "table",
        header: hasHead ? (rows[0] ?? []) : [],
        rows: hasHead ? rows.slice(1) : rows,
      });
    } else if (tag === "P" || tag === "DIV" || tag === "LI") {
      out.push(...readRichDocument(node.childNodes));
    } else {
      // An embed, figure or anything else: its text, if any, as a paragraph.
      pending.push(node);
      flush();
    }
  }
  flush();
  return out;
}
