import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
// Plain stretches of bold, italic and underlined text, and the rich-text
// editor's HTML for them: a closed codec over the shared HTML parser (no
// DOM). A text box that edits in place (Slide's card text) stores
// stretches and edits them as HTML, the editor's live document.

import { parseRichHtml, type RichHtmlNode } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { parseRichStyle } from "./rich-text-style.ts";

/** A stretch of text in one of the eight bold/italic/underline styles. */
export interface RichTextStretch {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
}

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Stretches as rich-text HTML: a paragraph per line. */
export function richStretchesHtml(runs: readonly RichTextStretch[]): string {
  const lines: string[] = [""];
  for (const stretch of runs)
    stretch.text.split("\n").forEach((piece, index) => {
      if (index) lines.push("");
      if (!piece) return;
      let html = escape(piece);
      if (stretch.underline) html = `<u>${html}</u>`;
      if (stretch.italic) html = `<i>${html}</i>`;
      if (stretch.bold) html = `<b>${html}</b>`;
      const last = lines.length - 1;
      const line = lines[last];
      if (line === undefined) throw new Error("Rich text has no output line");
      lines[last] = line + html;
    });
  return lines.map((line) => `<p>${line || "<br>"}</p>`).join("");
}

interface Format {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

const BLOCKS = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE"]);

/** Rich-text HTML back as stretches: blocks and line breaks become
 *  newlines; bold, italic and underline are kept, every other style dropped. */
export function htmlRichStretches(html: string): RichTextStretch[] {
  const { root } = parseRichHtml(
    html,
    wordProcessorPolicy(() => false),
    "fragment",
  );
  const out: RichTextStretch[] = [];
  const push = (text: string, format: Format) => {
    if (!text) return;
    const last = itemAt(out, out.length - 1);
    if (
      last &&
      !!last.bold === format.bold &&
      !!last.italic === format.italic &&
      !!last.underline === format.underline
    ) {
      out[out.length - 1] = { ...last, text: last.text + text };
      return;
    }
    out.push({
      text,
      ...(format.bold ? { bold: true } : {}),
      ...(format.italic ? { italic: true } : {}),
      ...(format.underline ? { underline: true } : {}),
    });
  };
  const formatOf = (stretch: RichTextStretch | undefined): Format => ({
    bold: !!stretch?.bold,
    italic: !!stretch?.italic,
    underline: !!stretch?.underline,
  });
  const newline = () => {
    const last = itemAt(out, out.length - 1);
    if (last && !last.text.endsWith("\n")) push("\n", formatOf(last));
  };
  const walk = (node: RichHtmlNode, format: Format) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        push(child.data ?? "", format);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = (child.tagName ?? "").toUpperCase();
      if (tag === "BR") {
        push("\n", format);
        continue;
      }
      const style = new Map(
        parseRichStyle(propertyAt(child.attributes, "style") ?? "").map((d) => [
          d.property,
          d.value,
        ]),
      );
      const weight = style.get("font-weight") ?? "";
      const decoration = `${style.get("text-decoration") ?? ""} ${style.get("text-decoration-line") ?? ""}`;
      const next: Format = {
        bold:
          format.bold ||
          tag === "B" ||
          tag === "STRONG" ||
          weight === "bold" ||
          Number.parseInt(weight, 10) >= 600,
        italic:
          format.italic || tag === "I" || tag === "EM" || style.get("font-style") === "italic",
        underline: format.underline || tag === "U" || decoration.includes("underline"),
      };
      const block = BLOCKS.has(tag);
      if (block) newline();
      walk(child, next);
      if (block) newline();
    }
  };
  walk(root, { bold: false, italic: false, underline: false });
  // A trailing break the editor keeps (an empty last paragraph) is no text.
  while (out.length) {
    const last = out[out.length - 1];
    if (!last) break;
    const text = last.text.replace(/\n+$/, "");
    if (text === last.text) break;
    if (text) out[out.length - 1] = { ...last, text };
    else out.pop();
  }
  return out;
}
