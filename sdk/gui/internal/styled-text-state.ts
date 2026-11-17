// Lowers styled content (sdk/gui/styled-text.ts) to the renderer's closed
// `StyledTextState`: plain text plus sorted ranges whose colours are retained
// theme paints, so a token still follows the accent and the mode.

import { colorThemeValue } from "../../platform/renderer/color-value.ts";
import type {
  StyledTextState,
  TextLinkState,
  TextRangeState,
  TextRangeFormat,
  ThemeColor,
} from "../../platform/renderer/types.ts";
import { Color } from "../../std/color.ts";
import {
  Run,
  badge,
  icon,
  run,
  type RunLink,
  type RunFormat,
  type StyledContent,
} from "../styled-text.ts";
import { resolveRun, toRun, formatRunValue } from "./run-access.ts";

export function rangeFormat(format: RunFormat): TextRangeFormat {
  const out: { -readonly [K in keyof TextRangeFormat]: TextRangeFormat[K] } = {};
  if (format.weight) out.weight = format.weight;
  if (format.italic !== undefined) out.italic = format.italic;
  if (format.fontStyle !== undefined) out.fontStyle = format.fontStyle;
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
  const resolved = resolveRun(content instanceof Run ? content : toRun(content));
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
      ...(segment.badge
        ? {
            badge: {
              label: segment.badge.label,
              spoken: segment.badge.spoken ?? segment.badge.label,
              ...(segment.badge.labelColor
                ? { labelColor: colorThemeValue(segment.badge.labelColor) }
                : {}),
            },
          }
        : {}),
    };
  });
  return { text: resolved.text, styled: { text: resolved.text, ranges, links } };
}

function colorOf(paint: ThemeColor): { color: Color; opacity: number } | null {
  const hex = (rgb: readonly number[]) =>
    `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
  if ("token" in paint) {
    const color = Color.parse(paint.token === "inherit" ? "foreground" : paint.token);
    const authored: { readonly token: string; readonly opacity?: number } = paint;
    return color ? { color, opacity: "opacity" in paint ? (authored.opacity ?? 1) : 1 } : null;
  }
  if ("rgb" in paint) return { color: Color.hex(hex(paint.rgb)), opacity: paint.opacity };
  if ("light" in paint && "rgb" in paint.light && "rgb" in paint.dark)
    return {
      color: Color.adaptive(hex(paint.light.rgb), hex(paint.dark.rgb)),
      opacity: paint.light.opacity,
    };
  return null;
}

function formatRun(content: string | Run, format: TextRangeFormat): Run {
  let value = run(content);
  if (format.chip) value = value.code();
  if (format.weight === "bold") value = value.bold();
  if (format.weight === "normal") value = value.normal();
  if (format.italic) value = value.italic();
  if (format.underline) value = value.underline(format.underlineStyle ?? "solid");
  if (format.strike) value = value.strike();
  const foreground = format.foreground ? colorOf(format.foreground) : null;
  if (foreground) value = value.color(foreground.color, foreground.opacity);
  const background = format.background ? colorOf(format.background) : null;
  if (background) value = value.background(background.color, background.opacity);
  if (format.scale !== undefined) value = value.size(format.scale);
  if (format.family) value = value.font(format.family);
  if (format.opacity !== undefined) value = value.opacity(format.opacity);
  if (format.baseline) value = value.baseline(format.baseline);
  return formatRunValue(value, {
    ...(format.weight === undefined ? {} : { weight: format.weight }),
    ...(format.italic === undefined ? {} : { italic: format.italic }),
    ...(format.fontStyle === undefined ? {} : { fontStyle: format.fontStyle }),
  });
}

/** Runs from the closed state (an editor's import): the inverse of
 *  `lowerStyledText`. A colour mix has no Color form and is dropped. */
export function raiseStyledText(state: StyledTextState): Run {
  const parts: (string | Run)[] = [];
  let at = 0;
  let linkParts: Run[] = [];
  let openLink: number | undefined;
  const closeLink = () => {
    if (openLink === undefined) return;
    const link = state.links[openLink];
    if (!link) {
      linkParts = [];
      openLink = undefined;
      return;
    }
    let linked = run(...linkParts).link(link.href);
    if (link.hover) {
      const hover = link.hover;
      linked = linked.hover(formatRun("", hover));
    }
    parts.push(linked);
    linkParts = [];
    openLink = undefined;
  };
  for (const range of state.ranges) {
    if (range.start > at) {
      closeLink();
      parts.push(state.text.slice(at, range.start));
    }
    if (range.link !== openLink) closeLink();
    const labelColor = range.badge?.labelColor ? colorOf(range.badge.labelColor) : null;
    // An icon or badge keeps its range's format (a coloured, bold or
    // dimmed shield) by sitting inside a run that carries it.
    const piece =
      range.icon && range.badge
        ? formatRun(
            badge(range.icon, range.badge.label, {
              ...(range.badge.spoken !== range.badge.label ? { spoken: range.badge.spoken } : {}),
              ...(labelColor ? { labelColor: labelColor.color } : {}),
            }),
            range.format,
          )
        : range.icon
          ? formatRun(icon(range.icon), range.format)
          : formatRun(state.text.slice(range.start, range.end), range.format);
    if (range.link !== undefined) {
      openLink = range.link;
      linkParts.push(piece);
    } else parts.push(piece);
    at = range.end;
  }
  closeLink();
  if (at < state.text.length) parts.push(state.text.slice(at));
  return run(...parts);
}
