// A styled document: blocks of styled runs (sdk/gui/styled-text.ts).
//
// Paragraphs, headings, lists, code, quotes, tables, rules, images and
// host-supplied embeds, each holding runs rather than markup. `MarkdownView`
// renders one; `markdownDocument(src)` builds one from markdown; a rich-text
// editor imports and exports one. It is a plain immutable value — no HTML,
// no CSS — so any renderer, and any program, can read it.
//
// Headless and DOM-free: it imports cleanly under `bun test`.

/**
 * Styled documents: blocks of styled text (paragraphs, headings, lists, code, quotes, tables, images) that a `MarkdownView` shows.
 *
 * A document is a plain value; make one from markdown, or from blocks.
 *
 * @example
 * ```wren
 * import "gui/styled-document" for StyledDocument
 * var doc = StyledDocument.markdown("# Notes\n\n- one\n- two")
 * System.print(StyledDocument.documentText(doc).split("\n")[0]) //> Notes
 * ```
 *
 * @example
 * ```ts
 * import { markdownDocument } from "../../sdk/gui/styled-document.ts";
 * const doc = markdownDocument("# Notes\n\n- one\n- two");
 * ```
 *
 * @wren-service
 */

import { emptyText, textValue } from "./internal/coercion.ts";
import { marked } from "../../vendor/marked/marked.mjs";
import { run, Run } from "./styled-text.ts";
import { Color } from "../std/color.ts";
import { inlineRuns } from "./internal/markdown-runs.ts";

/** An image in a paragraph, heading or table cell, optionally inside a link. */
export interface InlineImage {
  /** The inline piece is an image. */
  readonly kind: "image";
  /** The image address, or a key resolved by MarkdownView.resources. */
  readonly source: string;
  /** The image description, retained in the text-only projection. */
  readonly alt: string;
  /** An enclosing link's address, when the image is clickable. */
  readonly href?: string;
}

/** One piece of a document's inline content. */
export type DocumentInline =
  | {
      /** What this inline piece contains: text or image. */
      readonly kind: "text";
      /** The styled text of a text piece. */
      readonly text: Run;
    }
  | InlineImage;

// A Run remains the text-only projection (including image descriptions).
// Document readers additionally consume its retained inline content. Keeping
// the Run identity preserves existing text consumers and Wren's Run handles.
class DocumentRun extends Run {
  constructor(readonly inlines: readonly DocumentInline[]) {
    super(
      ...inlines.map((part) =>
        part.kind === "text"
          ? part.text
          : part.href
            ? run(part.alt).link(part.href)
            : run(part.alt),
      ),
    );
  }
}

/** Compose styled text and images for a paragraph, heading or table cell. */
export function documentRun(inlines: readonly DocumentInline[]): Run {
  return new DocumentRun(inlines.slice());
}

/** A document run's inline content; ordinary runs contain only styled text. */
export function documentInlines(text: Run): readonly DocumentInline[] {
  return text instanceof DocumentRun ? text.inlines : [{ kind: "text", text }];
}

/** Horizontal alignment of a table column. */
export type ColumnAlign = "left" | "center" | "right";

/**
 * One item of a list: its own blocks, and a checkbox state for a task.
 *
 * @wren-value
 */
export interface ListItem {
  /** The item's blocks. */
  readonly blocks: readonly Block[];
  /** true/false for a task-list item, absent for an ordinary one. */
  readonly checked?: boolean;
}

/**
 * Space around a paragraph or heading, in pixels, when it differs from the
 * document look's (a word processor's "space before/after").
 *
 * @wren-value
 */
export interface BlockSpacing {
  /** Space above, in pixels. */
  readonly before?: number;
  /** Space below, in pixels. */
  readonly after?: number;
}

/** An image beside the text on the right: its width, and at most this tall. */
export interface BlockFloat {
  /** Its width, in pixels. */
  readonly width: number;
  /** The tallest it may be, in pixels; none: its own height. */
  readonly maxHeight?: number;
}

/**
 * One block of a styled document; `kind` says which, and which fields it has.
 *
 * @wren-value
 */
export type Block =
  | {
      /** What the block is: `paragraph`, `heading`, `list`, `code`, `quote`, `table`, `rule`, `image` or `embed`. */
      readonly kind: "paragraph";
      /** A paragraph's or heading's text. */
      readonly text: Run;
      /** Space before and after a paragraph or heading, when it differs from the look's. */
      readonly spacing?: BlockSpacing;
    }
  | {
      readonly kind: "heading";
      /** A heading's level, 1 to 6. */
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly text: Run;
      readonly spacing?: BlockSpacing;
    }
  | {
      readonly kind: "list";
      /** Whether a list is numbered. */
      readonly ordered: boolean;
      /** The first number of an ordered list. */
      readonly start?: number;
      /** A bulleted list's marker: `disc` or `square`. */
      readonly marker?: "disc" | "square";
      /** Items whose paragraphs keep their space (blank lines between them). */
      readonly loose?: boolean;
      /** A list's items. */
      readonly items: readonly ListItem[];
    }
  | {
      readonly kind: "code";
      /** A code block's language (for its colouring; empty for none). */
      readonly language: string;
      /** A code block's text. */
      readonly code: string;
    }
  | {
      readonly kind: "quote";
      /** A quote's blocks. */
      readonly blocks: readonly Block[];
      /** A tinted callout panel rather than a plain quotation rule. */
      readonly callout?: boolean;
    }
  | {
      readonly kind: "table";
      /** Each column's alignment (null: the default). */
      readonly align: readonly (ColumnAlign | null)[];
      /** A table's header cells. */
      readonly header: readonly Run[];
      /** A table's rows of cells. */
      readonly rows: readonly (readonly Run[])[];
    }
  | { readonly kind: "rule" }
  | {
      readonly kind: "image";
      /** An address the view shows directly, or a resource key the host
       *  resolves (`MarkdownView.resources`). */
      readonly source: string;
      /** An image's description (read aloud, shown if it cannot load). */
      readonly alt: string;
      /** An image's caption. */
      readonly caption?: Run;
      /** Beside the text on the right, at this width (and no taller than
       *  maxHeight, scaled to fit), instead of in the flow. */
      readonly float?: BlockFloat;
    }
  | {
      readonly kind: "embed";
      /** An embed's key: the host fills it with its own widget (`MarkdownView.embed`). */
      readonly key: string;
    };

/**
 * A document: its blocks in reading order.
 *
 * @wren-value
 */
export interface StyledDocument {
  /** Its blocks, in reading order. */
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
          out.push(block.code);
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
  readonly href?: string;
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

function inline(tokens: readonly BlockToken[] | undefined): Run {
  const parts: (Run | InlineImage)[] = [];
  let pending: Run[] = [];
  const flush = () => {
    if (pending.length) parts.push(run(...pending));
    pending = [];
  };
  const walk = (list: readonly BlockToken[], style: (text: Run) => Run, href?: string) => {
    for (const token of list) {
      if (token.type === "image") {
        flush();
        parts.push({
          kind: "image",
          source: token.href ?? "",
          alt: run(...inlineRuns([token])).text,
          ...(href ? { href } : {}),
        });
      } else if (token.tokens) {
        const format = (text: Run): Run => {
          switch (token.type) {
            case "strong":
              return text.bold().color(Color.foreground);
            case "em":
              return text.italic();
            case "del":
              return text.strike();
            case "link":
              return text
                .color(Color.accent)
                .underline()
                .link(token.href ?? "");
            default:
              return text;
          }
        };
        walk(
          token.tokens,
          (text) => style(format(run(text))),
          token.type === "link" ? token.href : href,
        );
      } else pending.push(style(run(...inlineRuns([token]))));
    }
  };
  walk(tokens ?? [], (text) => text);
  flush();
  if (parts.every((part) => part instanceof Run)) return run(...parts);
  return documentRun(
    parts.map((part) => (part instanceof Run ? { kind: "text", text: part } : part)),
  );
}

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
        const text = emptyText(token.raw)
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/<[^>]*>/g, "")
          .trim();
        if (text) out.push({ kind: "paragraph", text: run(text) });
        break;
      }
      case "paragraph": {
        const parts = (token.tokens ?? []).filter((part) => part.raw.trim());
        const image = parts.length === 1 && parts[0]?.type === "image" ? parts[0] : null;
        if (image) out.push({ kind: "image", source: image.href ?? "", alt: image.text ?? "" });
        else out.push({ kind: "paragraph", text: inline(token.tokens) });
        break;
      }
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
        out.push({ kind: "code", language: token.lang ?? "", code: token.text ?? "" });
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
 * `baseUrl`, when given, resolves relative links and images against the source document.
 *
 * @wren-name markdown
 */
export function markdownDocument(source: string, baseUrl?: string): StyledDocument {
  const tokens = marked.lexer(textValue(emptyText(source)));
  if (baseUrl) {
    // Marked collects visitor return values as MaybePromise[]; this visitor is
    // entirely synchronous and returns only undefined, so there is no completion to own.
    // oxlint-disable-next-line typescript/no-floating-promises
    marked.walkTokens(tokens, (token: { type: string; href?: string }) => {
      if ((token.type === "link" || token.type === "image") && token.href) {
        try {
          token.href = new URL(token.href, baseUrl).href;
        } catch {
          /* Keep an invalid address as written. */
        }
      }
    });
  }
  return { blocks: blocksFrom(tokens as readonly BlockToken[]) };
}
