import { itemAt } from "../../std/array.ts";
import { resolveRichFontStack } from "./rich-text-families.ts";
import { richParagraphLayoutStyle } from "./rich-text-style.ts";
import type { RichComputedStyle, RichStyleFlow } from "./rich-style-flow.ts";
import type { RichParagraphPlan } from "./skia-rich-document.ts";
import type { ParagraphRangeFormat, StyledParagraphPaint } from "./skia-paragraph.ts";
import type { InputColor } from "./skia-api.ts";

type Paragraph = Extract<RichStyleFlow, { kind: "paragraph" }>;
export type RichParagraphPlacement = Pick<
  RichParagraphPlan,
  "gapBefore" | "insetLeft" | "insetRight" | "whitespace"
>;

/** A computed style's paragraph typography (for a box's own text, such as a
 * list marker), and the authored families the host could not resolve. */
export function skiaRichTypography(
  computed: RichComputedStyle,
  fonts: Parameters<typeof resolveRichFontStack>[1],
): { readonly style: RichParagraphPlan["style"]; readonly missingFamilies: readonly string[] } {
  const stack = resolveRichFontStack(computed.families, fonts);
  if (computed.weight === null || !["normal", "italic", "oblique"].includes(computed.style ?? ""))
    throw new Error("Rich paragraph requires resolved font emphasis");
  return Object.freeze({
    style: Object.freeze({
      ...richParagraphLayoutStyle(computed.paragraph),
      size: computed.size,
      lineHeight: computed.lineHeight,
      weight: computed.weight,
      fontStyle: computed.style as "normal" | "italic" | "oblique",
      fontFamilies: stack.aliases,
    }),
    missingFamilies: stack.missing,
  });
}

/** Lower computed document typography into the existing host paragraph contract.
 * Block layout supplies placement and whitespace; this does not flatten blocks
 * or admit objects without their own geometry/paint realization. */
export function skiaRichParagraphPlan(
  paragraph: Paragraph,
  placement: RichParagraphPlacement,
  fonts: Parameters<typeof resolveRichFontStack>[1],
  paint: Pick<StyledParagraphPaint, "color">,
  /** The box an embedded object takes in the line (its art is the host's to
   * draw); without it, an object is refused. */
  object?: (run: Paragraph["runs"][number]) => NonNullable<ParagraphRangeFormat["box"]>,
): { readonly plan: RichParagraphPlan; readonly missingFamilies: readonly string[] } {
  const base = paragraph.computed;
  const direction = richParagraphLayoutStyle(base.paragraph);
  const missing = new Set<string>();
  const resolved = new Map<RichComputedStyle, ReturnType<typeof resolveRichFontStack>>();
  const font = (computed: RichComputedStyle) => {
    let stack = resolved.get(computed);
    if (!stack) {
      stack = resolveRichFontStack(computed.families, fonts);
      resolved.set(computed, stack);
      for (const name of stack.missing) missing.add(name);
    }
    if (computed.weight === null || !["normal", "italic", "oblique"].includes(computed.style ?? ""))
      throw new Error("Rich paragraph requires resolved font emphasis");
    if (!Number.isFinite(computed.size) || computed.size <= 0)
      throw new Error("Rich paragraph requires a positive resolved font size");
    return stack.aliases;
  };
  const fontFamilies = font(base);
  const backgrounds: { start: number; end: number; color: InputColor }[] = [];
  const ranges = paragraph.runs.map((run) => {
    if (run.kind === "embed") {
      if (!object) throw new Error("Rich paragraph embed requires object layout");
      // An atomic inline box: decorations and inline backgrounds do not reach
      // into it, but a raised or lowered baseline carries it along.
      return Object.freeze({
        start: run.start,
        end: run.end,
        format: Object.freeze({
          fontFamilies: font(run.computed),
          scale: run.computed.size / base.size,
          box: Object.freeze({ ...object(run) }),
          ...(run.computed.text.baselineShift
            ? { baselineShift: run.computed.text.baselineShift }
            : {}),
        }),
      });
    }
    if (run.computed.paragraph.direction !== base.paragraph.direction)
      throw new Error("Rich inline direction requires bidi context layout");
    const text = run.computed.text;
    // One run draws its lines in one colour: CSS gives each line the colour
    // of the box that drew it, so two different ones cannot be honoured.
    const lines = [text.underline, text.strike].filter((value) => value !== null);
    if (lines.length === 2 && JSON.stringify(lines[0]) !== JSON.stringify(lines[1]))
      throw new Error("Rich underline and line-through in different colours");
    const decorationColor = itemAt(lines, 0);
    for (const color of text.backgrounds)
      backgrounds.push({ start: run.start, end: run.end, color: paint.color(color) });
    const weight = run.computed.weight;
    if (weight === null) throw new Error("Rich inline typography has no computed weight");
    return Object.freeze({
      start: run.start,
      end: run.end,
      format: Object.freeze({
        fontFamilies: font(run.computed),
        scale: run.computed.size / base.size,
        weight,
        fontStyle: run.computed.style as "normal" | "italic" | "oblique",
        lineHeight: run.computed.lineHeight,
        foreground: run.computed.foreground,
        ...(text.underline ? { underline: true } : {}),
        ...(text.strike ? { strike: true } : {}),
        ...(decorationColor &&
        JSON.stringify(decorationColor) !== JSON.stringify(run.computed.foreground)
          ? { decorationColor }
          : {}),
        ...(text.baselineShift ? { baselineShift: text.baselineShift } : {}),
      }),
    });
  });
  const baseWeight = base.weight;
  if (baseWeight === null) throw new Error("Rich paragraph typography has no computed weight");
  const plan: RichParagraphPlan = Object.freeze({
    ...placement,
    source: paragraph.source.text,
    hardBreaks: Object.freeze([...paragraph.source.hardBreaks]),
    style: Object.freeze({
      ...direction,
      size: base.size,
      lineHeight: base.lineHeight,
      weight: baseWeight,
      fontStyle: base.style as "normal" | "italic" | "oblique",
      fontFamilies,
    }),
    color: paint.color(base.foreground),
    ranges: Object.freeze(ranges),
    ...(backgrounds.length ? { backgrounds: Object.freeze(backgrounds) } : {}),
  });
  return Object.freeze({ plan, missingFamilies: Object.freeze([...missing]) });
}
