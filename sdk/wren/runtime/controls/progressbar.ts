// ProgressBar — a read-only bar showing how far along something is, on the
// toolkit `Progress` (chunky, the OS's own look).

import { Progress, foregroundColor, transparentColor } from "../../../sdk/gui/toolkit.ts";
import { defineClass } from "../../wren/bindings/define.ts";
import { MOUSE_EVENTS, VisualControl, made, numProp, wrenchEvent } from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { control } from "./types.ts";

export const ProgressBar = defineClass("ProgressBar", {
  description: "A bar that shows how far along something is, between Min and Max.",
  extends: VisualControl,
  constructors: { new: made("progressbar", "ProgressBar") },
  props: {
    value: numProp("Value", "How far along the bar is, between Min and Max.", 50),
    min: numProp("Min", "The value of an empty bar.", 0),
    max: numProp("Max", "The value of a full bar.", 100),
  },
  events: {
    Click: wrenchEvent(Event, "The user clicked the bar."),
    ...MOUSE_EVENTS,
  },
});

export const progressbar = control(ProgressBar, {
  type: "progressbar",
  icon: "wrench-progressbar",
  namePrefix: "Progress",
  defaultSize: { width: 150, height: 20 },
  minSize: { width: 20, height: 8 },
  build: (_mode, props) => {
    const widget = new Progress(0, 1).chunky().fill().m(0);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance<typeof ProgressBar>(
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
});
