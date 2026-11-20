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
// icon in the text; `badge(name, label)` puts one with a short label set
// inside it (a road shield with its number); `link(href)` makes a run open
// that address through the desktop's URL handler when clicked.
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

/**
 * Styled text: runs of text with their own weight, style, colour and size,
 * inline icons and links — composed like widgets and shown by any text
 * widget (`label.text = [...]`).
 *
 * A run is immutable: every modifier returns a new one. Runs nest, and an
 * inner run's setting wins over its parent's. A plain String is an unstyled
 * run. Colours are `Color` values, so a theme colour follows the desktop's
 * accent and mode. Markdown is explicit: `StyledText.markdown(src)`.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for Run
 * import "std/color" for Color
 * var status = ["Saved ", Run.new("report.txt").bold().underline(), " — ", Run.new("3 warnings").color(Color.warning)]
 * System.print(Run.new(status).text) //> Saved report.txt — 3 warnings
 * ```
 *
 * @wren-service
 */

import { Color } from "../std/color.ts";
import { markdownRuns } from "./internal/markdown-runs.ts";
import { setRunResolver, setRunFormatter } from "./internal/run-resolver.ts";
import { itemAt } from "../std/array.ts";

// Runs lowered: plain text plus sorted styled ranges, the closed value a
// renderer draws (a VectorCanvas text shape carries one, from `vectorText`).
export type {
  StyledTextState,
  TextBadgeState,
  TextLinkState,
  TextRangeFormat,
  TextRangeState,
} from "../platform/renderer/types.ts";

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
  readonly weight?: "normal" | "bold" | number;
  readonly italic?: boolean;
  /** Explicit slant takes precedence over the legacy italic flag. */
  readonly fontStyle?: "normal" | "italic" | "oblique";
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

/** How a badge's label is set inside its glyph and what a screen reader
 *  says for it. */
export interface BadgeOptions {
  /** What the badge reads as aloud ("Interstate 80"); the label when absent. */
  readonly spoken?: string;
  /** The label's colour; the run's own colour when absent (a filled glyph
   *  wants a contrasting one). */
  readonly labelColor?: Color;
}

/** The label a badge sets inside its icon. */
export interface RunBadge {
  /** The short text set inside the icon. */
  readonly label: string;
  /** What it reads as aloud; the label when absent. */
  readonly spoken?: string;
  /** The label's colour; the run's own when absent. */
  readonly labelColor?: Color;
}

/** One resolved piece of a run: offsets into its text, the style it
 *  carries on top of the run's own, its link, and an icon name for an
 *  inline icon (which covers exactly one U+FFFC) — with a label set inside
 *  it for a badge. */
export interface RunSegment {
  readonly start: number;
  readonly end: number;
  readonly format: RunFormat;
  readonly link?: RunLink;
  readonly icon?: string;
  readonly badge?: RunBadge;
}

/** A run's text and every styled piece of it, resolved: the flat value the
 *  toolkit hands the renderer. Segments are sorted and never overlap. */
export interface ResolvedRun {
  readonly text: string;
  readonly segments: readonly RunSegment[];
}

/** Anything a styled text is built from: text, a run, or a list of them. */
export type StyledContent = string | Run | readonly (string | Run)[];

/** The character an inline icon (or badge) occupies in a run's text. */
export const ICON_CHARACTER = "\uFFFC";

let make: (
  text: string,
  segments: readonly RunSegment[],
  format: RunFormat,
  link: RunLink | null,
) => Run;
let resolveOf: (value: Run) => ResolvedRun;
let plainOf: (value: Run) => string;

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
  const merged = { ...outer, ...inner };
  // A child's explicit legacy slant overrides its parent's newer slant field,
  // just as a child's font-style declaration overrides inherited CSS.
  if (inner.italic !== undefined && inner.fontStyle === undefined) merged.fontStyle = undefined;
  return merged;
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
 * var saved = Run.new(["Saved ", Run.new("report.txt").bold().underline(), " — ", Run.new("3 warnings").color(Color.warning)])
 * System.print(saved) //> Saved report.txt — 3 warnings
 * System.print(saved.text.count) //> 29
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
    plainOf = (value) => value.#plain();
    setRunResolver(resolveOf);
    setRunFormatter((value, format) => value.#with(format));
  }

  /** A run of text and nested runs, in order: `Run.new("very ", Run.new("big").bold())`. */
  constructor(...parts: readonly (string | Run)[]) {
    const { text, segments } = compose(parts);
    this.#text = text;
    this.#segments = segments;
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
    return this.#with({ italic: true, fontStyle: undefined });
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
      throw new Error(`Run: size ${String(relative)} must be a positive number.`);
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
  /** How the run's link looks while the pointer is over it: the style of
   *  another run, `.link(url).hover(run().underline())` (its text, if any,
   *  is not used). */
  hover(style: Run): Run {
    if (!this.#link) throw new Error("Run: hover() styles a link; call link(href) first.");
    return make(this.#text, this.#segments, this.#format, { ...this.#link, hover: style.#format });
  }

  /** The run resolved to its text and styled pieces: this run's own style
   *  under each child's, adjacent equal pieces joined. */
  #resolve(): ResolvedRun {
    const out: RunSegment[] = [];
    const push = (segment: RunSegment) => {
      if (segment.end <= segment.start) return;
      const last = itemAt(out, out.length - 1);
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
        ...(segment.badge ? { badge: segment.badge } : {}),
      });
      at = segment.end;
    }
    own(at, this.#text.length);
    return {
      text: this.#text,
      segments: out.filter((s) => s.icon || s.link || !isEmpty(s.format)),
    };
  }

  /** The run's text; icons read as their names in brackets, badges as
   *  their labels. */
  toString(): string {
    return this.#flatten((segment) =>
      segment.badge ? segment.badge.label : `[${segment.icon ?? ""}]`,
    );
  }

  /** The run's text with each icon replaced by `glyph(segment)`. */
  #flatten(glyph: (segment: RunSegment) => string): string {
    const { text, segments } = this.#resolve();
    let result = "",
      at = 0;
    for (const segment of segments) {
      if (!segment.icon) continue;
      result += text.slice(at, segment.start) + glyph(segment);
      at = segment.end;
    }
    return result + text.slice(at);
  }

  /** The run's plain text: badges as their labels, icons left out. */
  #plain(): string {
    return this.#flatten((segment) => segment.badge?.label ?? "").replaceAll(ICON_CHARACTER, "");
  }
}

/**
 * A run of text and nested runs: `run("very ", run("big").bold(), " deal")`,
 * the same as `Run.new(...)`.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for StyledText, Run
 * System.print(StyledText.run(["very ", Run.new("big").bold()])) //> very big
 * ```
 */
export function run(...parts: readonly (string | Run)[]): Run {
  return new Run(...parts);
}

/**
 * A pixel icon inline in the text, sized to it and wrapping with it. Names
 * are the desktop's icon names, never emoji.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for StyledText
 * System.print(StyledText.icon("warning-diamond")) //> [warning-diamond]
 * ```
 */
export function icon(name: string): Run {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`icon: "${name}" is not an icon name.`);
  return make(ICON_CHARACTER, [{ start: 0, end: 1, format: {}, icon: name }], {}, null);
}

/**
 * An icon with a short label set inside it — a road shield with its number,
 * a numbered marker — inline in the text. The icon is as tall as the line
 * and tinted with the run's colour; the label is set in the run's font at
 * the size that fits inside the icon (never below 8 pixels). A screen
 * reader says `spoken`, or the label; the plain text is the label.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for StyledText
 * System.print(StyledText.badge("shield-us", "30")) //> 30
 * System.print(StyledText.badge("shield-us", "30", {"spoken": "US Route 30"})) //> 30
 * ```
 */
export function badge(icon: string, label: string, options: BadgeOptions = {}): Run {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(icon)) throw new Error(`badge: "${icon}" is not an icon name.`);
  if (!label) throw new Error("badge: the label is empty.");
  const value: RunBadge = {
    label,
    ...(options.spoken !== undefined ? { spoken: options.spoken } : {}),
    ...(options.labelColor !== undefined ? { labelColor: options.labelColor } : {}),
  };
  return make(ICON_CHARACTER, [{ start: 0, end: 1, format: {}, icon, badge: value }], {}, null);
}

/**
 * The plain text of some content, icons left out and badges as their labels.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for StyledText, Run
 * System.print(StyledText.plainText(["Saved ", Run.new("x").bold()])) //> Saved x
 * ```
 */
export function plainText(content: StyledContent): string {
  if (typeof content === "string") return content;
  if (content instanceof Run) return plainOf(content);
  return plainOf(new Run(...content));
}

/**
 * Markdown's inline formatting as runs: `**bold**`, `*italic*`, `~~strike~~`,
 * `` `code` ``, `[links](url)`. Paragraphs join with a line break; block
 * structure (headings, lists, tables) is a document's, not a run's.
 *
 * @example
 * ```wren
 * import "gui/styled-text" for StyledText
 * System.print(StyledText.markdown("**Saved** `report.txt`")) //> Saved report.txt
 * ```
 */
export function markdown(source: string): Run {
  return markdownRuns(source);
}
