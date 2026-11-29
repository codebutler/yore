// A control's state looks on its widget. A widget has its own state styles
// (a button face's hover wash, a recipe's focus ring); a control's looks
// (Hover, Pressed, Selected, Focused in Properties) are the looks laid over
// them, which the toolkit keeps as their own layer (internal/state-layers.ts):
// the widget restyling itself (a Look or Icon row) keeps them, and taking a
// look away shows the widget's own again.

import type { Widget } from "../../../gui/toolkit.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { setPreviewState } from "../../../gui/internal/preview-state.ts";
import {
  lowerStateLooks,
  sameStateLooks,
  stateDebug,
  type StateLooks,
  type StateName,
} from "../state-looks.ts";

export interface StateStyles {
  /** Show these looks (`{}` shows the widget's own states). Looks equal to
   *  the ones shown paint nothing: the designer pushes every control's on
   *  every document change. */
  set(this: void, looks: StateLooks): void;
  /** Paint the widget as if it were in `state` (null: as it really is). */
  preview(this: void, state: StateName | null): void;
}

/** `name` is the control's, for the debug line only. */
export function stateStyles(widget: Widget, name: string): StateStyles {
  let looks: StateLooks = {};
  return {
    set(next) {
      if (sameStateLooks(looks, next)) return;
      looks = next;
      const states = lowerStateLooks(looks);
      stateDebug(`built ${name}: ${JSON.stringify(states)}`);
      widgetKernel(widget).setStateOverrides(states);
    },
    preview: (state) => {
      setPreviewState(widget, state);
    },
  };
}
