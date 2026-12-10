import { FRAME_PAPER } from "../../../platform/renderer/frame-defaults.ts";
import { styleOf } from "../style.ts";
import { buttonColor, foregroundColor, mixPaint, Widget } from "../widgets/widget.ts";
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

const BUTTON_LABEL: Record<WinButtonKind, string> = {
  close: "Close",
  min: "Minimize",
  max: "Zoom",
  collapse: "Collapse",
};

/** Semantic titlebar/window-control square realized by the frame renderer. */
export class WinButton extends Widget {
  constructor(kind: WinButtonKind, size: number, paper = false) {
    super(BUTTON_KIND[kind]);
    this.semantics({ role: "button", label: BUTTON_LABEL[kind] });
    this.w(size)
      .h(size)
      .relative()
      .flexNone()
      .cursor("pointer")
      .noDrag()
      .paintState(
        "pressed",
        styleOf({ background: mixPaint(foregroundColor(), 0.1, buttonColor()) }),
      );
    this.border(foregroundColor(0.7));
    this.paintBackground(buttonColor());
    this.paintForeground(foregroundColor(0.7));
    if (kind === "close" && paper) {
      this.paint({
        border: { width: 1, pattern: "solid", color: FRAME_PAPER.closeBorder },
        background: FRAME_PAPER.close,
      });
    }
  }
}
