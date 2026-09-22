// The common-prop → widget-style mapping every visual control shares. One
// place, so ForeColor/BackColor/Font/ToolTip paint the same on a Label as on
// a CommandButton (and, in F4, the same at run time as at design time).

import {
  hexColor,
  foregroundColor,
  type ThemeColor,
  type Widget,
} from "../../../../sdk/gui/toolkit.ts";
import type { PropValue } from "./types.ts";

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export interface AppearanceDefaults {
  /** The colours a null (theme) value falls back to. */
  readonly foreground: ThemeColor;
  readonly background: ThemeColor;
}

function colorOf(value: PropValue, fallback: ThemeColor): ThemeColor {
  return typeof value === "string" && HEX_COLOR.test(value) ? hexColor(value) : fallback;
}

/** Apply the common appearance props from `values` onto `widget`. */
export function applyAppearance(
  widget: Widget,
  values: Readonly<Record<string, PropValue>>,
  defaults: AppearanceDefaults,
): void {
  widget
    .color(colorOf(values.foreColor ?? null, defaults.foreground ?? foregroundColor()))
    .bg(colorOf(values.backColor ?? null, defaults.background))
    .weight(values.fontBold === true ? 700 : 400)
    .tooltip(typeof values.toolTip === "string" ? values.toolTip : "");
  const size = Number(values.fontSize);
  if (Number.isFinite(size) && size > 0) widget.size(size);
}
