// The common-prop → widget-style mapping every visual control shares. One
// place, so ForeColor/BackColor/Font/ToolTip paint the same on a Label as on
// a Button (and, in F4, the same at run time as at design time).

import {
  Color,
  colorPaint,
  foregroundColor,
  signal,
  type ThemeColor,
  type Widget,
} from "../../../gui/toolkit.ts";
import type { PropValue } from "./types.ts";

/**
 * A colour property's value, canonicalized: `Color` text — a theme colour
 * (`accent`), a hex (`#336699`) or a light/dark pair (`#336699/#88aadd`) —
 * or null when it is not a colour. Stored and written to YAML as is, so a
 * theme colour stays a token and follows the accent and mode.
 */
export function colorText(value: unknown): string | null {
  if (typeof value === "string") return Color.parse(value)?.toString() ?? null;
  // A Color value from a script arrives as its fields.
  if (value && typeof value === "object") {
    const { token, light, dark } = value as { token?: unknown; light?: unknown; dark?: unknown };
    const text =
      typeof token === "string" && token
        ? token
        : typeof light === "string" && typeof dark === "string"
          ? light === dark
            ? light
            : `${light}/${dark}`
          : "";
    return Color.parse(text)?.toString() ?? null;
  }
  return null;
}

/** A stored colour's text as the Color value a script reads (its fields),
 *  or null for the control's default. */
export function colorFields(value: unknown) {
  const color = typeof value === "string" ? Color.parse(value) : null;
  return color ? { ...color } : null;
}

/** The paint for a colour property's value, or null when it is not one. A
 *  theme colour or a pair stays live (see `colorPaint`). */
export function colorPaintOf(value: unknown): ThemeColor | null {
  const color = typeof value === "string" ? Color.parse(value) : null;
  return color ? colorPaint(color) : null;
}

/** What a rejected colour is told it should look like. */
export const COLOR_TEXT_HINT = 'a theme colour ("accent"), "#336699" or "#336699/#88aadd"';

export interface AppearanceDefaults {
  /** The colours a null (theme) value falls back to. */
  readonly foreground: ThemeColor;
  readonly background: ThemeColor;
}

function colorOf(value: PropValue, fallback: ThemeColor): ThemeColor {
  return colorPaintOf(value) ?? fallback;
}

function applyFamily(widget: Widget, family: PropValue): void {
  switch (family) {
    case "display":
      widget.displayFont();
      break;
    case "code":
      widget.codeFont();
      break;
    case "classic-mono":
      widget.classicMono();
      break;
    case "serif":
      widget.serif();
      break;
    case "workbench":
      widget.workbenchFont();
      break;
    case "technical":
      widget.technicalFont();
      break;
    case "chat":
      widget.chatFont();
      break;
    case "handwriting":
      widget.handwritingFont();
      break;
    default:
      widget.uiFont();
  }
}

/** Binds the common appearance props onto `widget`; call the returned
 *  function with the control's current values after every change. */
export function appearance(
  widget: Widget,
  defaults: AppearanceDefaults,
): (values: Readonly<Record<string, PropValue>>) => void {
  const italic = signal(false);
  const underline = signal(false);
  widget.bindItalic(italic).bindUnderline(underline);
  return (values) => {
    widget
      .color(colorOf(values.foreColor ?? null, defaults.foreground ?? foregroundColor()))
      .bg(colorOf(values.backColor ?? null, defaults.background))
      .weight(values.fontBold === true ? 700 : 400)
      .tooltip(typeof values.toolTip === "string" ? values.toolTip : "");
    applyFamily(widget, values.fontName ?? "");
    italic.set(values.fontItalic === true);
    underline.set(values.fontUnderline === true);
    const size = Number(values.fontSize);
    if (Number.isFinite(size) && size > 0) widget.size(size);
  };
}
