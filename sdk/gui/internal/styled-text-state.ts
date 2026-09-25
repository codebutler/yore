// Lowers styled content (sdk/gui/styled-text.ts) to the renderer's closed
// `StyledTextState`: plain text plus sorted ranges whose colours are retained
// theme paints, so a token still follows the accent and the mode.

import { colorThemeValue } from "../../platform/renderer/css-color.ts";
import type {
  StyledTextState,
  TextLinkState,
  TextRangeState,
  TextRangeStyle,
} from "../../platform/renderer/types.ts";
import { Run, toRun, type RunLink, type RunStyle, type StyledContent } from "../styled-text.ts";

export function rangeStyle(style: RunStyle): TextRangeStyle {
  const out: { -readonly [K in keyof TextRangeStyle]: TextRangeStyle[K] } = {};
  if (style.weight) out.weight = style.weight;
  if (style.italic !== undefined) out.italic = style.italic;
  if (style.underline !== undefined) out.underline = style.underline;
  if (style.strike !== undefined) out.strike = style.strike;
  if (style.color) out.foreground = colorThemeValue(style.color, style.colorOpacity ?? 1);
  if (style.background)
    out.background = colorThemeValue(style.background, style.backgroundOpacity ?? 1);
  if (style.size !== undefined) out.scale = style.size;
  if (style.font) out.family = style.font;
  if (style.opacity !== undefined) out.opacity = style.opacity;
  if (style.baseline) out.baseline = style.baseline;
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
          ...(segment.link.hover ? { hover: rangeStyle(segment.link.hover) } : {}),
        });
      }
    }
    return {
      start: segment.start,
      end: segment.end,
      style: rangeStyle(segment.style),
      ...(link !== undefined ? { link } : {}),
      ...(segment.icon ? { icon: segment.icon } : {}),
    };
  });
  return { text: resolved.text, styled: { text: resolved.text, ranges, links } };
}
