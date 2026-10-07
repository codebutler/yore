// Rich text ⇄ styled blocks: the DOM realization behind
// `RichTextEditor.setDocument` / `getDocument` (sdk/gui/styled-document.ts).
//
// Export writes semantic markup the editor's own commands produce (b, i, u,
// s, sup, sub, code, a, a coloured span), so text imported here edits like
// text typed there. Import reads that markup back, plus the colour spans the
// editor writes for theme colours, into closed StyledTextState ranges.

import type { RichTextBlock } from "../rich-text-contract.ts";
import type {
  StyledTextState,
  TextLinkState,
  TextRangeFormat,
  TextRangeState,
  ThemeColor,
} from "../types.ts";
import { cssColor } from "./css-color.ts";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPES[c]);

function wrapRange(text: string, format: TextRangeFormat): string {
  let html = escape(text).replace(/\n/g, "<br>");
  const style: string[] = [];
  if (format.fontStyle || format.italic === false)
    style.push(`font-style:${format.fontStyle ?? "normal"}`);
  if (format.foreground) style.push(`color:${cssColor(format.foreground)}`);
  if (format.background) style.push(`background-color:${cssColor(format.background)}`);
  if (format.scale !== undefined && !format.chip) style.push(`font-size:${format.scale}em`);
  if (typeof format.weight === "number" || format.weight === "normal")
    style.push(`font-weight:${format.weight}`);
  if (format.opacity !== undefined) style.push(`opacity:${format.opacity}`);
  if (style.length) html = `<span style="${escape(style.join(";"))}">${html}</span>`;
  if (format.chip || format.family === "code" || format.family === "mono")
    html = `<code>${html}</code>`;
  if (format.baseline) html = `<${format.baseline}>${html}</${format.baseline}>`;
  if (format.strike) html = `<s>${html}</s>`;
  if (format.underline) html = `<u>${html}</u>`;
  if (format.italic && !format.fontStyle) html = `<i>${html}</i>`;
  if (format.weight === "bold") html = `<b>${html}</b>`;
  return html;
}

/** Inline markup for styled text. Icons have no rich-text form and drop. */
export function inlineHtml(state: StyledTextState): string {
  let html = "";
  let at = 0;
  let openLink: number | undefined;
  const closeLink = () => {
    if (openLink !== undefined) html += "</a>";
    openLink = undefined;
  };
  for (const range of state.ranges) {
    if (range.start > at) {
      closeLink();
      html += escape(state.text.slice(at, range.start)).replace(/\n/g, "<br>");
    }
    if (range.link !== openLink) {
      closeLink();
      if (range.link !== undefined) {
        html += `<a href="${escape(state.links[range.link].href)}">`;
        openLink = range.link;
      }
    }
    if (!range.icon) html += wrapRange(state.text.slice(range.start, range.end), range.format);
    at = range.end;
  }
  closeLink();
  if (at < state.text.length) html += escape(state.text.slice(at)).replace(/\n/g, "<br>");
  return html;
}

/** Block markup for a document. */
export function documentHtml(blocks: readonly RichTextBlock[]): string {
  return blocks
    .map((block): string => {
      switch (block.kind) {
        case "paragraph":
          return `<p>${inlineHtml(block.text) || "<br>"}</p>`;
        case "heading":
          return `<h${block.level}>${inlineHtml(block.text)}</h${block.level}>`;
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          const items = block.items.map((item) => {
            const only = item.length === 1 && item[0].kind === "paragraph" ? item[0] : null;
            return `<li>${only ? inlineHtml(only.text) : documentHtml(item)}</li>`;
          });
          return `<${tag}>${items.join("")}</${tag}>`;
        }
        case "quote":
          return `<blockquote>${documentHtml(block.blocks)}</blockquote>`;
        case "code":
          return `<pre><code>${escape(block.text)}</code></pre>`;
        case "rule":
          return "<hr>";
        case "table": {
          const cells = (row: readonly StyledTextState[], tag: "th" | "td") =>
            `<tr>${row.map((cell) => `<${tag}>${inlineHtml(cell)}</${tag}>`).join("")}</tr>`;
          return `<table><thead>${cells(block.header, "th")}</thead><tbody>${block.rows
            .map((row) => cells(row, "td"))
            .join("")}</tbody></table>`;
        }
      }
    })
    .join("");
}

// ── Import ────────────────────────────────────────────────────────────────

/** A colour the editor wrote back into a closed paint: a theme token
 *  (`rgb(var(--c-accent) / 0.5)`, `var(--bg-window)`) or an rgb/hex. */
export function parseColor(css: string): ThemeColor | null {
  const value = css.trim();
  const token = /^rgb\(var\(--c-([a-z]+)\)\s*(?:\/\s*([\d.]+))?\)$/.exec(value);
  if (token) {
    const name = token[1] === "fg" ? "foreground" : token[1];
    if (
      ["accent", "foreground", "background", "warning", "success", "danger", "share"].includes(name)
    )
      return {
        token: name as "accent",
        opacity: token[2] === undefined ? 1 : Number(token[2]),
      };
  }
  const surface = /^var\(--bg-(window|button|input)\)$/.exec(value);
  if (surface) return { token: surface[1] as "window" };
  const hex = /^#([\da-f]{6})$/i.exec(value);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], opacity: 1 };
  }
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(value);
  if (rgb)
    return {
      rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])],
      opacity: rgb[4] === undefined ? 1 : Number(rgb[4]),
    };
  return null;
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

function sameFormat(a: TextRangeFormat, b: TextRangeFormat): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Styled text from inline markup. */
export function readInline(nodes: Iterable<Node>): StyledTextState {
  let text = "";
  const ranges: TextRangeState[] = [];
  const links: TextLinkState[] = [];
  const linkIndex = new Map<string, number>();
  const walk = (node: Node, format: TextRangeFormat, link: number | undefined) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node.textContent ?? "").replace(/\s+/g, " ");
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
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName;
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
    const color = node.getAttribute("color") ?? node.style.color;
    const foreground = color ? parseColor(color) : null;
    if (foreground) next = { ...next, foreground };
    const background = node.style.backgroundColor ? parseColor(node.style.backgroundColor) : null;
    if (background) next = { ...next, background };
    const weight = node.style.fontWeight;
    if (weight === "bold" || weight === "normal") next = { ...next, weight };
    else if (
      weight &&
      Number.isFinite(Number(weight)) &&
      Number(weight) >= 1 &&
      Number(weight) <= 1000
    )
      next = { ...next, weight: Number(weight) };
    const fontStyle = node.style.fontStyle;
    if (fontStyle === "normal" || fontStyle === "italic" || fontStyle === "oblique")
      next = { ...next, fontStyle };
    const scale = /^([\d.]+)em$/.exec(node.style.fontSize);
    if (scale) next = { ...next, scale: Number(scale[1]) };
    if (tag === "A") {
      const href = node.getAttribute("href");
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

/** Blocks from an editor's content (or any element's children). */
export function readDocument(root: ParentNode): RichTextBlock[] {
  const out: RichTextBlock[] = [];
  let pending: Node[] = [];
  const flush = () => {
    if (!pending.length) return;
    const text = readInline(pending);
    pending = [];
    if (text.text) out.push({ kind: "paragraph", text });
  };
  for (const node of root.childNodes) {
    if (!(node instanceof HTMLElement) || INLINE_TAGS.has(node.tagName)) {
      pending.push(node);
      continue;
    }
    flush();
    const tag = node.tagName;
    const heading = /^H([1-6])$/.exec(tag);
    if (heading) {
      out.push({
        kind: "heading",
        level: Number(heading[1]) as 1 | 2 | 3 | 4 | 5 | 6,
        text: readInline(node.childNodes),
      });
    } else if (tag === "UL" || tag === "OL") {
      out.push({
        kind: "list",
        ordered: tag === "OL",
        items: [...node.children]
          .filter((child) => child.tagName === "LI")
          .map((li) => readDocument(li)),
      });
    } else if (tag === "BLOCKQUOTE") {
      out.push({ kind: "quote", blocks: readDocument(node) });
    } else if (tag === "PRE") {
      out.push({ kind: "code", text: node.textContent ?? "" });
    } else if (tag === "HR") {
      out.push({ kind: "rule" });
    } else if (tag === "TABLE") {
      const rows = [...node.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map((cell) => readInline(cell.childNodes)),
      );
      const hasHead = !!node.querySelector("thead, th");
      out.push({
        kind: "table",
        header: hasHead ? (rows[0] ?? []) : [],
        rows: hasHead ? rows.slice(1) : rows,
      });
    } else if (tag === "P" || tag === "DIV" || tag === "LI") {
      const blocks = readDocument(node);
      out.push(...blocks);
    } else {
      // An embed, figure or anything else: its text, if any, as a paragraph.
      pending.push(node);
      flush();
    }
  }
  flush();
  return out;
}
