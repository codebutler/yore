// A control's state looks on its widget. A widget has its own state styles
// (a button face's hover wash, a recipe's focus ring); a control's looks
// (Hover, Pressed, Selected, Focused in Properties) go over them as the
// widget's `paint.states`, and taking a look away puts the widget's own back.
//
// So the widget's own are kept apart as `base`: captured once the build's
// props are applied, and again by `reface` whenever a property change may
// have restyled the face (the designer's Look or Icon rows: the face writes
// its own states, and must not find the looks already in them). `reface`
// puts `base` back for the change and takes the face's new states as `base`.

import type { Widget } from "../../../gui/toolkit.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { setPreviewState } from "../../../gui/internal/preview-state.ts";
import type { NamedPaintStates } from "../../../platform/renderer/types.ts";
import {
  composeStates,
  sameStateLooks,
  stateDebug,
  type StateLooks,
  type StateName,
} from "../state-looks.ts";

export interface StateStyles {
  /** Show these looks (`{}` shows the widget's own states). Looks equal to
   *  the ones shown paint nothing: the designer pushes every control's on
   *  every document change. */
  set(looks: StateLooks): void;
  /** Paint the widget as if it were in `state` (null: as it really is). */
  preview(state: StateName | null): void;
  /** Run `change`, which may restyle the widget's face, keeping the looks
   *  over whatever states the face ends with. */
  reface(change: () => void): void;
}

/** `name` is the control's, for the debug line only. */
export function stateStyles(widget: Widget, name: string): StateStyles {
  const kernel = widgetKernel(widget);
  const current = (): NamedPaintStates => ({ ...kernel.state.paint.states });
  let base = current();
  let looks: StateLooks = {};
  const write = () => {
    const states = composeStates(base, looks);
    stateDebug(`built ${name}: ${JSON.stringify(states)}`);
    // `paint` drops a key set to undefined: no states at all is none.
    kernel.paint({ states: Object.keys(states).length ? states : undefined });
  };
  const shown = () => Object.keys(looks).length > 0;
  return {
    set(next) {
      if (sameStateLooks(looks, next)) return;
      looks = next;
      write();
    },
    preview: (state) => setPreviewState(widget, state),
    reface(change) {
      if (!shown()) {
        change();
        base = current();
        return;
      }
      kernel.paint({ states: Object.keys(base).length ? base : undefined });
      // A setter that throws still leaves the widget with its looks on.
      try {
        change();
      } finally {
        base = current();
        write();
      }
    },
  };
}
