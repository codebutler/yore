// The common-prop → widget-style mapping every visual control shares. One
// place, so ForeColor/BackColor/Font/ToolTip paint the same on a Label as on
// a Button (and, in F4, the same at run time as at design time).

import {
  foregroundColor,
  hexColor,
  signal,
  type ThemeColor,
  type Widget,
} from "../../../../sdk/gui/toolkit.ts";
import type { PropValue } from "./types.ts";

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** The faces the Font editor offers: the toolkit's semantic families (there
 *  is no arbitrary font-family), labelled by the face each one renders. "" is
 *  the window's own face. Stored as `fontName`. */
export const FONT_FAMILIES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "VT323 (default)" },
  { value: "display", label: "Bitcount" },
  { value: "code", label: "Geist Mono" },
  { value: "classic-mono", label: "Courier" },
  { value: "serif", label: "Instrument Serif" },
  { value: "workbench", label: "Workbench" },
  { value: "technical", label: "Share Tech Mono" },
  { value: "chat", label: "Cairo" },
  { value: "handwriting", label: "Comic Neue" },
];

export interface AppearanceDefaults {
  /** The colours a null (theme) value falls back to. */
  readonly foreground: ThemeColor;
  readonly background: ThemeColor;
}

function colorOf(value: PropValue, fallback: ThemeColor): ThemeColor {
  return typeof value === "string" && HEX_COLOR.test(value) ? hexColor(value) : fallback;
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
