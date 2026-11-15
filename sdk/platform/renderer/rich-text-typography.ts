import { propertyAt } from "../../std/record.ts";
import { RICH_TEXT_PAGE_BLOCKS } from "./rich-text-profiles.ts";
import {
  parseRichFontFamilies,
  resolveRichFontFamilies,
  type RichFontFamily,
} from "./rich-text-families.ts";
import {
  resolveRichTextMetrics,
  type RichMetricEnvironment,
  type RichTextMetrics,
} from "./rich-text-metrics.ts";
import {
  parseRichStyle,
  resolveRichFontEmphasis,
  richFontSizeKeywords,
  type RichFontEmphasis,
} from "./rich-text-style.ts";

export interface RichTypography extends RichTextMetrics, RichFontEmphasis {
  readonly families: readonly RichFontFamily[];
}
export interface RichTypographyEnvironment {
  readonly initialFamilies: readonly RichFontFamily[];
  /** The profile's bundled mono face, distinct from a CSS monospace generic. */
  readonly monoFamilies: readonly RichFontFamily[];
  metrics(families: readonly RichFontFamily[]): RichMetricEnvironment;
}

/** Computed font values for an admitted HTML element. This lowers persisted
 * document formatting, not toolkit CSS. Block layout and paint are separate. */
export function resolveRichElementTypography(
  parent: RichTypography,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
  host: RichTypographyEnvironment,
): RichTypography {
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? node.tagName : undefined;
  const ua: string[] = [];
  if (tag === "B" || tag === "STRONG") ua.push("font-weight:bolder");
  if (tag && /^(H[1-6]|TH)$/.test(tag)) ua.push("font-weight:bold");
  if (tag && ["I", "EM", "CITE", "DFN", "VAR", "ADDRESS"].includes(tag))
    ua.push("font-style:italic");
  const heading = tag
    ? ({ H1: 2, H2: 1.5, H3: 1.17, H4: 1, H5: 0.83, H6: 0.67 } as Record<string, number>)[tag]
    : undefined;
  if (heading !== undefined) ua.push(`font-size:${String(heading)}em`);
  if (tag === "BIG") ua.push("font-size:larger");
  if (tag && ["SMALL", "SUB", "SUP"].includes(tag)) ua.push("font-size:smaller");
  if (tag && ["PRE", "CODE", "KBD", "SAMP", "TT"].includes(tag)) ua.push("font-family:monospace");
  const resolve = (
    source: string,
    defaults: RichTypography,
    reverted = defaults,
  ): RichTypography => {
    const declarations = parseRichStyle(source);
    const families = resolveRichFontFamilies(
      parent.families,
      declarations,
      host.initialFamilies,
      defaults.families,
      reverted.families,
    );
    const emphasis = resolveRichFontEmphasis(parent, declarations, defaults, reverted);
    if (emphasis.weight === null || emphasis.style === null)
      throw new Error("Unresolved rich font emphasis");
    return Object.freeze({
      families,
      ...resolveRichTextMetrics(parent, declarations, host.metrics(families), defaults, reverted),
      ...emphasis,
    });
  };
  const reverted = resolve(ua.join(";"), parent);
  let defaults = reverted;
  if (tag === "FONT") {
    const face = propertyAt(node.attributes, "face");
    if (face) defaults = { ...defaults, families: parseRichFontFamilies(face) };
    const size = propertyAt(node.attributes, "size")
      ?.trim()
      .match(/^([+-]?)(\d+)/);
    if (size) {
      const value = Number(size[2]) * (size[1] === "-" ? -1 : 1) + (size[1] ? 3 : 0);
      defaults = resolve(
        `font-size:${String(richFontSizeKeywords[Math.min(7, Math.max(1, value)) - 1])}`,
        defaults,
      );
    }
  }
  if (tag === "PRE")
    defaults = resolve(`font-size:${String(RICH_TEXT_PAGE_BLOCKS.code.size)}px`, {
      ...defaults,
      families: host.monoFamilies,
    });
  if (tag === "BLOCKQUOTE") defaults = resolve("font-style:italic", defaults);
  const profileHeading = tag
    ? (RICH_TEXT_PAGE_BLOCKS.heading.sizes as Record<string, number>)[tag]
    : undefined;
  if (profileHeading !== undefined)
    defaults = resolve(`font-size:${String(profileHeading)}em`, defaults);
  return resolve(propertyAt(node.attributes, "style") ?? "", defaults, reverted);
}
