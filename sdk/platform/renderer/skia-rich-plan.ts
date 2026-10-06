import { resolveRichFontStack } from "./rich-text-families.ts";
import { richParagraphLayoutStyle } from "./rich-text-style.ts";
import type { RichComputedStyle, RichStyleFlow } from "./rich-style-flow.ts";
import type { RichParagraphPlan } from "./skia-rich-document.ts";
import type { StyledParagraphPaint } from "./skia-paragraph.ts";

type Paragraph = Extract<RichStyleFlow, { kind: "paragraph" }>;
export type RichParagraphPlacement = Pick<
  RichParagraphPlan,
  "gapBefore" | "insetLeft" | "insetRight" | "whitespace"
>;

/** Lower computed document typography into the existing host paragraph contract.
 * Block layout supplies placement and whitespace; this does not flatten blocks
 * or admit objects without their own geometry/paint realization. */
export function skiaRichParagraphPlan(
  paragraph: Paragraph,
  placement: RichParagraphPlacement,
  fonts: Parameters<typeof resolveRichFontStack>[1],
  paint: Pick<StyledParagraphPaint, "color">,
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
  const ranges = paragraph.runs.map((run) => {
    if (run.kind === "embed") throw new Error("Rich paragraph embed requires object layout");
    if (run.computed.paragraph.direction !== base.paragraph.direction)
      throw new Error("Rich inline direction requires bidi context layout");
    return Object.freeze({
      start: run.start,
      end: run.end,
      format: Object.freeze({
        fontFamilies: font(run.computed),
        scale: run.computed.size / base.size,
        weight: run.computed.weight!,
        fontStyle: run.computed.style as "normal" | "italic" | "oblique",
        lineHeight: run.computed.lineHeight,
        foreground: run.computed.foreground,
      }),
    });
  });
  const plan: RichParagraphPlan = Object.freeze({
    ...placement,
    source: paragraph.source.text,
    hardBreaks: Object.freeze([...paragraph.source.hardBreaks]),
    style: Object.freeze({
      ...direction,
      size: base.size,
      lineHeight: base.lineHeight,
      weight: base.weight!,
      fontStyle: base.style as "normal" | "italic" | "oblique",
      fontFamilies,
    }),
    color: paint.color(base.foreground),
    ranges: Object.freeze(ranges),
  });
  return Object.freeze({ plan, missingFamilies: Object.freeze([...missing]) });
}
