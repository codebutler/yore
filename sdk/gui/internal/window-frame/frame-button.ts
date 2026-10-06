import { styleOf } from "../style.ts";
import {
  accentColor,
  buttonColor,
  foregroundColor,
  mixPaint,
  rgbColor,
  Widget,
} from "../widgets/widget.ts";
import type { WidgetKind } from "../../../platform/renderer/types.ts";

type WinButtonKind = "close" | "min" | "max" | "collapse";
type WindowControlWidgetKind = Extract<
  WidgetKind,
  "window-close" | "window-minimize" | "window-maximize" | "window-collapse"
>;

const BUTTON_KIND: Record<WinButtonKind, WindowControlWidgetKind> = {
  close: "window-close",
  min: "window-minimize",
  max: "window-maximize",
  collapse: "window-collapse",
};

/** Semantic titlebar/window-control square realized by the frame renderer. */
export class WinButton extends Widget {
  constructor(kind: WinButtonKind, size: number, paper = false) {
    super(BUTTON_KIND[kind]);
    this.w(size)
      .h(size)
      .relative()
      .flexNone()
      .cursor("pointer")
      .noDrag()
      .active(styleOf({ background: mixPaint(foregroundColor(), 0.1, buttonColor()) }));
    this.border(foregroundColor(0.7));
    this.paintBackground(buttonColor());
    this.paintForeground(foregroundColor(0.7));
    if (kind === "close" && paper) {
      this.border(accentColor(0.75));
      this.paint({ background: mixPaint(accentColor(), 0.18, rgbColor(255, 255, 255)) });
    }
  }
}
