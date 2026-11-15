// Markdown → runs (sdk/gui/styled-text.ts `markdown`): marked's inline
// tokens become styled runs, never HTML. Headless.

import { emptyText, textValue } from "./coercion.ts";
import { Color } from "../../std/color.ts";
import { marked } from "../../../vendor/marked/marked.mjs";
import { run, type Run } from "../styled-text.ts";

/** The subset of marked's inline token shape this module reads. */
interface InlineToken {
  readonly type: string;
  readonly raw: string;
  readonly text?: string;
  readonly href?: string;
  readonly tokens?: readonly InlineToken[];
}

const MARKDOWN_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/** marked escapes `&<>"'` in the text it keeps; runs hold the characters. */
function unescape(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => MARKDOWN_ENTITIES[entity] ?? entity);
}

/** Runs for a list of marked inline tokens (also the block-level document
 *  builder's, sdk/gui/styled-document.ts). */
export function inlineRuns(tokens: readonly InlineToken[]): Run[] {
  const out: Run[] = [];
  for (const token of tokens) {
    const children = () => inlineRuns(token.tokens ?? []);
    switch (token.type) {
      case "strong":
        // Strong text stands out of dimmed text around it (a quote).
        out.push(
          run(...children())
            .bold()
            .color(Color.foreground),
        );
        break;
      case "em":
        out.push(run(...children()).italic());
        break;
      case "del":
        out.push(run(...children()).strike());
        break;
      case "codespan":
        out.push(run(unescape(token.text ?? "")).code());
        break;
      case "link":
        // Markdown links read as links: the accent colour, underlined.
        out.push(
          run(...children())
            .color(Color.accent)
            .underline()
            .link(token.href ?? ""),
        );
        break;
      case "br":
        out.push(run("\n"));
        break;
      case "image":
        out.push(run(unescape(token.text ?? "")));
        break;
      case "text":
        out.push(token.tokens ? run(...children()) : run(unescape(token.text ?? "")));
        break;
      case "escape":
        out.push(run(token.text ?? ""));
        break;
      default:
        // Raw HTML and anything unknown stay the text that was written.
        out.push(run(token.raw));
    }
  }
  return out;
}

/** Markdown's inline formatting as runs; paragraphs join with a line break. */
export function markdownRuns(source: string): Run {
  const blocks = marked.lexer(textValue(emptyText(source)));
  const parts: Run[] = [];
  for (const block of blocks as readonly InlineToken[]) {
    const inline =
      block.tokens ??
      (block.type === "space" ? null : [{ type: "text", raw: block.raw, text: block.raw }]);
    if (!inline) continue;
    if (parts.length) parts.push(run("\n"));
    parts.push(...inlineRuns(inline));
  }
  return run(...parts);
}
