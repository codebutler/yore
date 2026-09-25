// Lowers styled content (sdk/gui/styled-text.ts) to the renderer's closed
// `StyledTextState`: plain text plus sorted ranges whose colours are retained
// theme paints, so a token still follows the accent and the mode.

import { colorThemeValue } from "../../platform/renderer/css-color.ts";
import type {
  StyledTextState,
  TextLinkState,
  TextRangeState,
  TextRangeFormat,
} from "../../platform/renderer/types.ts";
import { Run, toRun, type RunLink, type RunFormat, type StyledContent } from "../styled-text.ts";

export function rangeFormat(format: RunFormat): TextRangeFormat {
  const out: { -readonly [K in keyof TextRangeFormat]: TextRangeFormat[K] } = {};
  if (format.weight) out.weight = format.weight;
  if (format.italic !== undefined) out.italic = format.italic;
  if (format.underline !== undefined) out.underline = format.underline;
  if (format.underline && format.underlineStyle === "dotted") out.underlineStyle = "dotted";
  if (format.code) out.chip = true;
  if (format.strike !== undefined) out.strike = format.strike;
  if (format.color) out.foreground = colorThemeValue(format.color, format.colorOpacity ?? 1);
  if (format.background)
    out.background = colorThemeValue(format.background, format.backgroundOpacity ?? 1);
  if (format.size !== undefined) out.scale = format.size;
  if (format.font) out.family = format.font;
  if (format.opacity !== undefined) out.opacity = format.opacity;
  if (format.baseline) out.baseline = format.baseline;
  return out;
}

/** The plain text and, when anything is styled, the styled state. A plain
 *  string (or a run with no styled piece) lowers to text alone, so every
 *  renderer draws it exactly as plain text. */
export function lowerStyledText(content: StyledContent): {
  readonly text: string;
  readonly styled: StyledTextState | undefined;
} {
  if (typeof content === "string") return { text: content, styled: undefined };
  const resolved = (content instanceof Run ? content : toRun(content)).resolve();
  if (!resolved.segments.length) return { text: resolved.text, styled: undefined };
  const links: TextLinkState[] = [];
  const linkIndex = new Map<RunLink, number>();
  const ranges: TextRangeState[] = resolved.segments.map((segment) => {
    let link: number | undefined;
    if (segment.link) {
      link = linkIndex.get(segment.link);
      if (link === undefined) {
        link = links.length;
        linkIndex.set(segment.link, link);
        links.push({
          href: segment.link.href,
          ...(segment.link.hover ? { hover: rangeFormat(segment.link.hover) } : {}),
        });
      }
    }
    return {
      start: segment.start,
      end: segment.end,
      format: rangeFormat(segment.format),
      ...(link !== undefined ? { link } : {}),
      ...(segment.icon ? { icon: segment.icon } : {}),
    };
  });
  return { text: resolved.text, styled: { text: resolved.text, ranges, links } };
}
