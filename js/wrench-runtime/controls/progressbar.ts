// ProgressBar — a read-only bar showing how far along something is, on the
// toolkit `Progress` (chunky, the OS's own look).

import { Progress, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import {
  COMMON_PROPS,
  MOUSE_EVENTS,
  commonDefaults,
  numberSpec,
  type ControlType,
} from "./types.ts";

export const progressbar: ControlType = {
  type: "progressbar",
  label: "ProgressBar",
  icon: "wrench-progressbar",
  namePrefix: "Progress",
  defaultSize: { width: 150, height: 20 },
  minSize: { width: 20, height: 8 },
  props: [
    ...COMMON_PROPS,
    numberSpec("value", "Value", "How far along the bar is, between Min and Max."),
    numberSpec("min", "Min", "The value of an empty bar."),
    numberSpec("max", "Max", "The value of a full bar."),
  ],
  events: [
    { name: "Click", params: [], description: "The user clicked the bar." },
    ...MOUSE_EVENTS,
  ],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), value: 50, min: 0, max: 100 }),
  build: (_mode, props) => {
    const widget = new Progress(0, 1).chunky().fill().m(0);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance(
      widget,
      props,
      (values) => {
        const min = Number(values.min ?? 0);
        const max = Number(values.max ?? 100);
        const value = Number(values.value ?? 0);
        widget.fraction(max > min ? (value - min) / (max - min) : 0).opacity(dimmed(values));
        look(values);
      },
      (fire) => void widget.onClick(() => fire("Click")),
    );
  },
};
