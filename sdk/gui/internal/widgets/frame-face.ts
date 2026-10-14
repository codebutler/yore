// Paint-only face behind a Frame's content.
import type { Color } from "../../../std/color.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import { Widget, colorPaint } from "./widget.ts";

export class FrameFace extends Widget {
  readonly #title: WidgetId;
  constructor(title: WidgetId) {
    super("box");
    this.#title = title;
  }

  frameColor(color: Color): this {
    return this.paint({
      titledFrame: {
        title: this.#title,
        border: { color: colorPaint(color), width: 1, pattern: "solid" },
      },
    });
  }
}
