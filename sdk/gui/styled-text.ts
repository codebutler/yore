// Styled text: runs composed like widgets.
//
//   new Label("Saved ", run("report.txt").bold().underline(), " — ",
//             run("3 warnings").color(Color.warning))
//
// A `Run` is an immutable value. Its fluent methods are the ones widgets use
// for type (`bold`, `italic`, `underline`, `color`, …) and return a new run.
// Runs nest — `run("very ", run("important").underline(), " note").bold()` —
// and an inner run's own setting wins over its parent's, the way a nested
// span does. A plain string is an unstyled run. `icon(name)` puts a pixel
// icon in the text; `link(href)` makes a run open that address through the
// desktop's URL handler when clicked.
//
// Paragraph settings (alignment, line spacing, wrapping) belong to the widget
// that shows the text, never to a run. Markdown is explicit: `markdown(src)`
// turns markdown into runs; a plain string is never parsed.
//
// Storage is flat: a run holds its text plus the styled ranges of its
// children, resolved when it is built, so a run never contains a run. The
// toolkit lowers it to the renderer's closed `StyledTextState`.
//
// Headless and DOM-free: it imports cleanly under `bun test`.

import { Color } from "../std/color.ts";
import { marked } from "../../vendor/marked/marked.mjs";

/** The typeface families a run may name. */
export type RunFont =
  | "ui"
  | "mono"
  | "code"
  | "classic-mono"
  | "serif"
  | "display"
  | "workbench"
  | "technical"
  | "chat"
  | "handwriting"
  | "prose";

/** A run's own type settings. An absent field inherits from the run around
 *  it, and finally from the widget showing the text. */
export interface RunFormat {
  readonly weight?: "normal" | "bold";
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** How an underline is drawn (solid unless set). */
  readonly underlineStyle?: "solid" | "dotted";
  readonly strike?: boolean;
  /** Inline code: a faint rounded chip behind the text. */
  readonly code?: boolean;
  readonly color?: Color;
  readonly colorOpacity?: number;
  readonly background?: Color;
  readonly backgroundOpacity?: number;
  /** Font size relative to the widget's: 1.5 is half again as large. */
  readonly size?: number;
  readonly font?: RunFont;
  readonly opacity?: number;
  readonly baseline?: "super" | "sub";
}

/** Where a link goes and how it looks under the pointer. */
export interface RunLink {
  readonly href: string;
  readonly hover?: RunFormat;
}

/** One resolved piece of a run: offsets into its text, the style it
 *  carries on top of the run's own, its link, and an icon name for an
 *  inline icon (which covers exactly one U+FFFC). */
export interface RunSegment {
  readonly start: number;
  readonly end: number;
  readonly format: RunFormat;
  readonly link?: RunLink;
  readonly icon?: string;
}

/** A run's text and every styled piece of it, resolved: the flat value the
 *  toolkit hands the renderer. Segments are sorted and never overlap. */
export interface ResolvedRun {
  readonly text: string;
  readonly segments: readonly RunSegment[];
}

/** Anything a styled text is built from: text, a run, or a list of them. */
export type StyledContent = string | Run | readonly (string | Run)[];

/** The character an inline icon occupies in a run's text. */
export const ICON_CHARACTER = "\uFFFC";

let make: (
  text: string,
  segments: readonly RunSegment[],
  format: RunFormat,
  link: RunLink | null,
) => Run;
let resolveOf: (value: Run) => ResolvedRun;

/** A run's text and every styled piece of it, resolved (the toolkit's view
 *  of a run; its own fields are private). */
export function resolveRun(value: Run): ResolvedRun {
  return resolveOf(value);
}

/** Children's text and styled pieces, each child resolved in turn. */
function compose(parts: readonly (string | Run)[]): {
  text: string;
  segments: RunSegment[];
} {
  let text = "";
  const segments: RunSegment[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const resolved = resolveOf(part);
    for (const segment of resolved.segments)
      segments.push({
        ...segment,
        start: segment.start + text.length,
        end: segment.end + text.length,
      });
    text += resolved.text;
  }
  return { text, segments };
}

function merge(outer: RunFormat, inner: RunFormat): RunFormat {
  return { ...outer, ...inner };
}

function isEmpty(format: RunFormat): boolean {
  for (const key in format) if (format[key as keyof RunFormat] !== undefined) return false;
  return true;
}

function sameFormat(a: RunFormat, b: RunFormat): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof RunFormat>;
  for (const key of keys) {
    const x = a[key],
      y = b[key];
    if (x === y) continue;
    if (x && y && typeof x === "object" && typeof y === "object" && x.equals(y)) continue;
    return false;
  }
  return true;
}

/**
 * A piece of styled text: immutable, composed like a widget.
 *
 * Every modifier returns a new run; runs nest, and an inner run's setting
 * wins over its parent's.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for Run
 * import "std/color" for Color
 * var saved = Run.new("Saved ", Run.new("report.txt").bold().underline(), " — ", Run.new("3 warnings").color(Color.warning))
 * System.print(saved) //> Saved report.txt — 3 warnings
 * ```
 */
export class Run {
  #text = "";
  /** Pieces contributed by children, each already carrying the child's own
   *  style; the parts of the text no child styled are absent. */
  #segments: readonly RunSegment[] = [];
  #format: RunFormat = {};
  #link: RunLink | null = null;

  static {
    make = (text, segments, format, link) => {
      const value = new Run();
      value.#text = text;
      value.#segments = segments;
      value.#format = format;
      value.#link = link;
      return value;
    };
    resolveOf = (value) => value.#resolve();
  }

  /** A run of text and nested runs, in order: `Run.new("very ", Run.new("big").bold())`. */
  constructor(...parts: readonly (string | Run)[]) {
    const { text, segments } = compose(parts);
    this.#text = text;
    this.#segments = segments;
  }

  /** A pixel icon inline in the text, sized to it (`Run.icon("warning-diamond")`); the desktop's icon names, never emoji. */
  static icon(name: string): Run {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
      throw new Error(`icon: "${name}" is not an icon name.`);
    return make(ICON_CHARACTER, [{ start: 0, end: 1, format: {}, icon: name }], {}, null);
  }

  /** Markdown's inline formatting as runs: **bold**, *italic*, ~~strike~~, `code`, [links](url). Explicit: a plain string is never parsed. */
  static markdown(source: string): Run {
    return markdownRun(source);
  }

  /** The run's text, with U+FFFC where an icon sits. */
  get text(): string {
    return this.#text;
  }

  #with(format: RunFormat): Run {
    return make(this.#text, this.#segments, merge(this.#format, format), this.#link);
  }

  /** Bold type. */
  bold(): Run {
    return this.#with({ weight: "bold" });
  }
  /** Regular weight, undoing a bold run around it. */
  normal(): Run {
    return this.#with({ weight: "normal" });
  }
  /** Italic type. */
  italic(): Run {
    return this.#with({ italic: true });
  }
  /** A line under the text, solid or dotted. */
  underline(style: "solid" | "dotted" = "solid"): Run {
    return this.#with({ underline: true, underlineStyle: style === "dotted" ? style : undefined });
  }
  /** A line through the text. */
  strike(): Run {
    return this.#with({ strike: true });
  }
  /** The text colour; a theme colour follows the desktop's accent and mode. */
  color(color: Color, opacity = 1): Run {
    return this.#with({ color, colorOpacity: opacity });
  }
  /** A colour behind the text. */
  background(color: Color, opacity = 1): Run {
    return this.#with({ background: color, backgroundOpacity: opacity });
  }
  /** Font size relative to the widget's (1 = the same, 2 = twice as large). */
  size(relative: number): Run {
    if (!Number.isFinite(relative) || relative <= 0)
      throw new Error(`Run: size ${relative} must be a positive number.`);
    return this.#with({ size: relative });
  }
  /** Inline code: the program-text face, a little smaller, on a faint
   *  accent chip. */
  code(): Run {
    return this.#with({
      code: true,
      font: "code",
      size: 0.92,
      background: Color.accent,
      backgroundOpacity: 0.08,
    });
  }
  /** The system monospace face. */
  mono(): Run {
    return this.#with({ font: "mono" });
  }
  /** A named typeface family. */
  font(family: RunFont): Run {
    return this.#with({ font: family });
  }
  /** How opaque the text is, 0 to 1. */
  opacity(value: number): Run {
    return this.#with({ opacity: Math.max(0, Math.min(1, value)) });
  }
  /** Raise the text above the baseline ("super") or lower it below ("sub"). */
  baseline(position: "super" | "sub"): Run {
    return this.#with({ baseline: position });
  }
  /** Make the run a link. Clicking it opens href through the desktop's URL
   *  handler, unless the widget showing it has an `onLink` handler. */
  link(href: string): Run {
    return make(this.#text, this.#segments, this.#format, { href, hover: this.#link?.hover });
  }
  /** How the run's link looks while the pointer is over it:
   *  `.link(url).hover((s) => s.underline())`. */
  hover(refine: (style: Run) => Run): Run {
    if (!this.#link) throw new Error("Run: hover() styles a link; call link(href) first.");
    const hover = refine(make("", [], {}, null)).#format;
    return make(this.#text, this.#segments, this.#format, { ...this.#link, hover });
  }

  /** The run resolved to its text and styled pieces: this run's own style
   *  under each child's, adjacent equal pieces joined. */
  #resolve(): ResolvedRun {
    const out: RunSegment[] = [];
    const push = (segment: RunSegment) => {
      if (segment.end <= segment.start) return;
      const last = out[out.length - 1];
      if (
        last &&
        last.end === segment.start &&
        !last.icon &&
        !segment.icon &&
        last.link === segment.link &&
        sameFormat(last.format, segment.format)
      ) {
        out[out.length - 1] = { ...last, end: segment.end };
      } else out.push(segment);
    };
    const own = (start: number, end: number) => {
      push({
        start,
        end,
        format: this.#format,
        ...(this.#link ? { link: this.#link } : {}),
      });
    };
    let at = 0;
    for (const segment of this.#segments) {
      own(at, segment.start);
      const link = segment.link ?? this.#link ?? undefined;
      push({
        start: segment.start,
        end: segment.end,
        format: merge(this.#format, segment.format),
        ...(link ? { link } : {}),
        ...(segment.icon ? { icon: segment.icon } : {}),
      });
      at = segment.end;
    }
    own(at, this.#text.length);
    return {
      text: this.#text,
      segments: out.filter((s) => s.icon || s.link || !isEmpty(s.format)),
    };
  }

  /** The run's text; icons read as their names in brackets. */
  toString(): string {
    const { text, segments } = this.#resolve();
    let result = "",
      at = 0;
    for (const segment of segments) {
      if (!segment.icon) continue;
      result += text.slice(at, segment.start) + `[${segment.icon}]`;
      at = segment.end;
    }
    return result + text.slice(at);
  }
}

/** A run of text and nested runs: `run("very ", run("big").bold(), " deal")`
 *  (the same as `new Run(...)`). */
export function run(...parts: readonly (string | Run)[]): Run {
  return new Run(...parts);
}

/** A pixel icon inline in the text (`Run.icon`). */
export function icon(name: string): Run {
  return Run.icon(name);
}

/** Content as one run: a string, a run, or a list of either. */
export function toRun(content: StyledContent): Run {
  if (typeof content === "string") return run(content);
  if (content instanceof Run) return content;
  return run(...(content as readonly (string | Run)[]));
}

/** The plain text of some content, icons left out. */
export function plainText(content: StyledContent): string {
  if (typeof content === "string") return content;
  return toRun(content).text.replaceAll(ICON_CHARACTER, "");
}

// ── Markdown ──────────────────────────────────────────────────────────────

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
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => MARKDOWN_ENTITIES[entity]);
}

/** Runs for a list of marked inline tokens. Exported for the block-level
 *  document builder. */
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

/**
 * Markdown's inline formatting as runs: `**bold**`, `*italic*`, `~~strike~~`,
 * `` `code` ``, `[links](url)`. Paragraphs join with a line break; block
 * structure (headings, lists, tables) is a document's, not a run's.
 */
export function markdown(source: string): Run {
  return markdownRun(source);
}

function markdownRun(source: string): Run {
  const blocks = marked.lexer(String(source ?? ""));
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
