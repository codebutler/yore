// Styled blocks → rich text: the DOM realization behind
// `RichTextEditor.setDocument` (sdk/gui/styled-document.ts).
//
// Export writes semantic markup the editor's own commands produce (b, i, u,
// s, sup, sub, code, a, a coloured span), so text imported here edits like
// text typed there. The read half, shared by both renderers, is
// `../rich-text-blocks-read.ts`.

import type { RichTextBlock } from "../rich-text-contract.ts";
import type { StyledTextState, TextRangeFormat } from "../types.ts";
import { cssColor } from "./css-color.ts";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);

function wrapRange(text: string, format: TextRangeFormat): string {
  let html = escape(text).replace(/\n/g, "<br>");
  const style: string[] = [];
  if (format.fontStyle || format.italic === false)
    style.push(`font-style:${format.fontStyle ?? "normal"}`);
  if (format.foreground) style.push(`color:${cssColor(format.foreground)}`);
  if (format.background) style.push(`background-color:${cssColor(format.background)}`);
  if (format.scale !== undefined && !format.chip) style.push(`font-size:${String(format.scale)}em`);
  if (typeof format.weight === "number" || format.weight === "normal")
    style.push(`font-weight:${String(format.weight)}`);
  if (format.opacity !== undefined) style.push(`opacity:${String(format.opacity)}`);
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
        const link = state.links[range.link];
        if (!link) throw new RangeError(`Styled text link ${String(range.link)} is out of range`);
        html += `<a href="${escape(link.href)}">`;
        openLink = range.link;
      }
    }
    // An icon has no place in the document; a badge leaves its label.
    if (range.badge) html += wrapRange(range.badge.label, range.format);
    else if (!range.icon) html += wrapRange(state.text.slice(range.start, range.end), range.format);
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
          return `<h${String(block.level)}>${inlineHtml(block.text)}</h${String(block.level)}>`;
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          const items = block.items.map((item) => {
            const first = item[0];
            const only = item.length === 1 && first?.kind === "paragraph" ? first : null;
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
