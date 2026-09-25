// A styled document: blocks of styled runs (sdk/gui/styled-text.ts).
//
// Paragraphs, headings, lists, code, quotes, tables, rules, images and
// host-supplied embeds, each holding runs rather than markup. `MarkdownView`
// renders one; `markdownDocument(src)` builds one from markdown; a rich-text
// editor imports and exports one. It is a plain immutable value — no HTML,
// no CSS — so any renderer, and any program, can read it.
//
// Headless and DOM-free: it imports cleanly under `bun test`.

import { marked } from "../../vendor/marked/marked.mjs";
import { run, type Run } from "./styled-text.ts";
import { inlineRuns } from "./internal/markdown-runs.ts";

/** Horizontal alignment of a table column. */
export type ColumnAlign = "left" | "center" | "right";

/** One item of a list: its own blocks, and a checkbox state for a task. */
export interface ListItem {
  readonly blocks: readonly Block[];
  /** true/false for a task-list item, absent for an ordinary one. */
  readonly checked?: boolean;
}

/** Space around a paragraph or heading, in pixels, when it differs from the
 *  document look's (a word processor's "space before/after"). */
export interface BlockSpacing {
  readonly before?: number;
  readonly after?: number;
}

/** One block of a styled document. */
export type Block =
  | { readonly kind: "paragraph"; readonly text: Run; readonly spacing?: BlockSpacing }
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly text: Run;
      readonly spacing?: BlockSpacing;
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      /** The first number of an ordered list. */
      readonly start?: number;
      readonly marker?: "disc" | "square";
      /** Items whose paragraphs keep their space (blank lines between them). */
      readonly loose?: boolean;
      readonly items: readonly ListItem[];
    }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  | {
      readonly kind: "quote";
      readonly blocks: readonly Block[];
      /** A tinted callout panel rather than a plain quotation rule. */
      readonly callout?: boolean;
    }
  | {
      readonly kind: "table";
      readonly align: readonly (ColumnAlign | null)[];
      readonly header: readonly Run[];
      readonly rows: readonly (readonly Run[])[];
    }
  | { readonly kind: "rule" }
  | {
      readonly kind: "image";
      /** An address the view shows directly, or a resource key the host
       *  resolves (`MarkdownView.resources`). */
      readonly source: string;
      readonly alt: string;
      readonly caption?: Run;
      /** Beside the text on the right, at this width (and no taller than
       *  maxHeight, scaled to fit), instead of in the flow. */
      readonly float?: { readonly width: number; readonly maxHeight?: number };
    }
  | {
      /** A place the host fills with its own widget (`MarkdownView.embed`). */
      readonly kind: "embed";
      readonly key: string;
    };

/** A document: its blocks in reading order. */
export interface StyledDocument {
  readonly blocks: readonly Block[];
}

/** A document from blocks. */
export function styledDocument(blocks: readonly Block[]): StyledDocument {
  return { blocks };
}

/** Every run-bearing block's text, in order — for search, a11y, tests. */
export function documentText(document: StyledDocument): string {
  const out: string[] = [];
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      switch (block.kind) {
        case "paragraph":
        case "heading":
          out.push(block.text.text);
          break;
        case "list":
          for (const item of block.items) walk(item.blocks);
          break;
        case "quote":
          walk(block.blocks);
          break;
        case "code":
          out.push(block.text);
          break;
        case "table":
          out.push(block.header.map((cell) => cell.text).join("\t"));
          for (const row of block.rows) out.push(row.map((cell) => cell.text).join("\t"));
          break;
        case "image":
          if (block.caption) out.push(block.caption.text);
          break;
      }
    }
  };
  walk(document.blocks);
  return out.join("\n");
}

// ── Markdown ──────────────────────────────────────────────────────────────

/** The subset of marked's block token shape this module reads. */
interface BlockToken {
  readonly type: string;
  readonly raw: string;
  readonly text?: string;
  readonly depth?: number;
  readonly lang?: string;
  readonly ordered?: boolean;
  readonly start?: number | "";
  readonly task?: boolean;
  readonly checked?: boolean;
  readonly loose?: boolean;
  readonly items?: readonly BlockToken[];
  readonly tokens?: readonly BlockToken[];
  readonly align?: readonly (ColumnAlign | null)[];
  readonly header?: readonly { readonly tokens: readonly BlockToken[] }[];
  readonly rows?: readonly (readonly { readonly tokens: readonly BlockToken[] }[])[];
}

const inline = (tokens: readonly BlockToken[] | undefined): Run => run(...inlineRuns(tokens ?? []));

function blocksFrom(tokens: readonly BlockToken[]): Block[] {
  const out: Block[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
        // A reference-link definition: marked already resolved its uses.
        break;
      case "html": {
        // Raw HTML shows as the text a browser would: comments vanish, tags
        // drop, their text stays. It is never markup here.
        const text = (token.raw ?? "")
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/<[^>]*>/g, "")
          .trim();
        if (text) out.push({ kind: "paragraph", text: run(text) });
        break;
      }
      case "paragraph":
        out.push({ kind: "paragraph", text: inline(token.tokens) });
        break;
      case "text":
        // A tight list item's content: inline tokens with no paragraph.
        out.push({
          kind: "paragraph",
          text: token.tokens ? inline(token.tokens) : run(token.text ?? ""),
        });
        break;
      case "heading":
        out.push({
          kind: "heading",
          level: Math.min(6, Math.max(1, token.depth ?? 1)) as 1 | 2 | 3 | 4 | 5 | 6,
          text: inline(token.tokens),
        });
        break;
      case "code":
        out.push({ kind: "code", language: token.lang ?? "", text: token.text ?? "" });
        break;
      case "blockquote":
        out.push({ kind: "quote", blocks: blocksFrom(token.tokens ?? []) });
        break;
      case "hr":
        out.push({ kind: "rule" });
        break;
      case "list":
        out.push({
          kind: "list",
          ordered: token.ordered === true,
          ...(token.ordered && typeof token.start === "number" && token.start !== 1
            ? { start: token.start }
            : {}),
          ...(token.loose ? { loose: true } : {}),
          items: (token.items ?? []).map((item) => ({
            // marked puts a task's checkbox first in its tokens; the state
            // is on the item, so the checkbox token is not content.
            blocks: blocksFrom((item.tokens ?? []).filter((t) => t.type !== "checkbox")),
            ...(item.task ? { checked: item.checked === true } : {}),
          })),
        });
        break;
      case "table":
        out.push({
          kind: "table",
          align: token.align ?? [],
          header: (token.header ?? []).map((cell) => inline(cell.tokens)),
          rows: (token.rows ?? []).map((row) => row.map((cell) => inline(cell.tokens))),
        });
        break;
      default:
        // Raw HTML and anything unknown stay the text that was written.
        if (token.raw.trim()) out.push({ kind: "paragraph", text: run(token.raw.trim()) });
    }
  }
  return out;
}

/**
 * A document from markdown (GitHub-flavoured: tables, task lists, fenced
 * code, strikethrough). Explicit: a plain string is never parsed.
 */
export function markdownDocument(source: string): StyledDocument {
  return { blocks: blocksFrom(marked.lexer(String(source ?? "")) as readonly BlockToken[]) };
}
