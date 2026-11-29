import { propertyAt } from "../../std/record.ts";
import { richOwnDecoration } from "./rich-text-decoration.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";
import type { ThemeColor } from "./types.ts";

/** Inline paint and placement a document run carries beyond its font: what
 * CSS propagates (decorations, with the colour of the box that drew them),
 * what an inline ancestor paints behind it (a highlight), the baseline a
 * sub/superscript moves it to, and the word-processor recipe's per-block
 * spacing and white space. Paint, not typography: fonts resolve separately. */
export interface RichTextPaint {
  /** The colour of the nearest box that introduced an underline, or null. */
  readonly underline: ThemeColor | null;
  readonly strike: ThemeColor | null;
  /** The inline backgrounds painted behind the run, outermost first (a
   * translucent one shows the ones around it; block backgrounds are box
   * paint). */
  readonly backgrounds: readonly ThemeColor[];
  /** Pixels, positive lowering the run (CSS vertical-align sub/super). */
  readonly baselineShift: number;
  /** The recipe's letter spacing in pixels; null keeps the document's. */
  readonly letterSpacing: number | null;
  readonly whitespace: "normal" | "pre-wrap";
}

export const RICH_TEXT_PAINT: RichTextPaint = Object.freeze({
  underline: null,
  strike: null,
  backgrounds: [],
  baselineShift: 0,
  letterSpacing: null,
  whitespace: "normal",
});

const lineNames = new Set(["underline", "line-through", "none"]);

/** Resolve an element's run paint from its parent's. `foreground` is the
 * element's own computed colour (a decoration takes the colour of the box
 * that draws it); `parentSize` is the parent's font size, which CSS uses
 * for the sub/super offset. Anything this cannot resolve exactly throws. */
export function resolveRichTextPaint(
  parent: RichTextPaint,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
  context: {
    readonly foreground: ThemeColor;
    readonly parentSize: number;
    readonly block: boolean;
    css(value: string): ThemeColor;
  },
): RichTextPaint {
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? (node.tagName ?? "") : "";
  const declarations = parseRichStyle(propertyAt(node.attributes, "style") ?? "");
  // Decorations propagate from the box that draws them, in its colour.
  const own = richOwnDecoration(tag, node.attributes);
  if (!own) throw new Error("Rich text decoration is not resolved");
  const decoration = richSpecifiedValue(declarations, "text-decoration", ["text-decoration-line"]);
  if (decoration.kind === "value")
    for (const word of decoration.declaration.value.toLowerCase().split(/\s+/))
      if (!lineNames.has(word)) throw new Error(`Rich text decoration is not implemented: ${word}`);
  const link = tag === "A" && propertyAt(node.attributes, "href") !== undefined && !own.authored;
  const lines = link ? ["underline"] : own.lines;
  // An authored `none` does not remove a decoration an ancestor draws.
  const underline = lines.includes("underline") ? context.foreground : parent.underline;
  const strike = lines.includes("line-through") ? context.foreground : parent.strike;
  // Backgrounds do not inherit, but an inline box's paints behind its
  // descendants; a block's background is its box's paint instead.
  const specified = richSpecifiedValue(declarations, "background-color");
  let ownBackground: ThemeColor | null = null;
  if (specified.kind === "unresolved")
    throw new Error(`Rich background is not resolved: ${specified.declaration.value}`);
  if (specified.kind === "value") {
    const value = specified.declaration.value.toLowerCase();
    if (["inherit", "unset", "initial", "revert", "revert-layer", "currentcolor"].includes(value))
      throw new Error(`Rich background is not resolved: ${value}`);
    const color = context.css(value);
    if (!("opacity" in color) || color.opacity > 0) ownBackground = color;
  }
  // An opaque background hides the ones around it; a translucent one is
  // painted over them, as nested inline boxes paint in CSS.
  const opaque = (color: ThemeColor) => !("opacity" in color) || color.opacity >= 1;
  const backgrounds = context.block
    ? []
    : ownBackground
      ? opaque(ownBackground)
        ? [ownBackground]
        : [...parent.backgrounds, ownBackground]
      : parent.backgrounds;
  // Sub/superscript: Chromium shifts the baseline by the parent's font size
  // (sub: size / 5 + 1 down; super: size / 3 + 1 up), once per element, so
  // nested scripts add up. Authored vertical alignment is not resolved here.
  for (const property of ["vertical-align", "font-variant-position", "display", "all"])
    if (richSpecifiedValue(declarations, property).kind !== "absent")
      throw new Error(`Rich inline layout is not implemented: ${property}`);
  const shift =
    tag === "SUB" ? context.parentSize / 5 + 1 : tag === "SUP" ? -(context.parentSize / 3 + 1) : 0;
  const pre = tag === "PRE";
  return Object.freeze({
    underline,
    strike,
    backgrounds,
    baselineShift: parent.baselineShift + shift,
    letterSpacing: pre ? 0 : parent.letterSpacing,
    whitespace: pre ? "pre-wrap" : parent.whitespace,
  });
}

/** The highlight an element's own `background-color` paints as a block box,
 * or null. */
export function richBlockBackground(
  attributes: Readonly<Record<string, string>>,
  css: (value: string) => ThemeColor,
): ThemeColor | null {
  const specified = richSpecifiedValue(
    parseRichStyle(propertyAt(attributes, "style") ?? ""),
    "background-color",
  );
  if (specified.kind === "absent") return null;
  if (specified.kind === "unresolved")
    throw new Error(`Rich background is not resolved: ${specified.declaration.value}`);
  const color = css(specified.declaration.value.toLowerCase());
  return "opacity" in color && color.opacity === 0 ? null : color;
}
