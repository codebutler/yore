// HSlider — a horizontal value slider (VB6's HScrollBar, which VB programs
// used as one), on the toolkit `Slider`.

import { Slider, transparentColor, foregroundColor } from "../../../sdk/gui/toolkit.ts";
import { defineClass } from "../../wren/bindings/define.ts";
import { INPUT_EVENTS, VisualControl, made, numProp, wrenchEvent } from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, type ControlFire } from "./instance.ts";
import { control } from "./types.ts";

/** Scroll is the provisional stream (a drag, and each key). Change is the
 *  commit: once when the drag is released, and once after each key. Change
 *  is the default event, so a `*_Change` handler has to see that commit.
 *  Both write the position back, so `Value` reads what the user sees. */
export function wireSliderEvents(widget: Slider, fire: ControlFire): void {
  widget.onInput((value) => fire("Scroll", { value }));
  widget.onChangeEvent((event) => fire("Change", { value: Number(event.value) }));
}

/** A slider's own rows and events (HSlider, VSlider). */
export const SLIDER = {
  props: {
    value: numProp("Value", "The current position, between Min and Max.", 0),
    min: numProp("Min", "The value at the start of the track.", 0),
    max: numProp("Max", "The value at the end of the track.", 100),
    smallChange: numProp("SmallChange", "How far one arrow key moves it.", 1, { min: 1 }),
    largeChange: numProp("LargeChange", "How far one Page key moves it.", 10, { min: 1 }),
  },
  events: {
    Change: wrenchEvent(Event, "The user settled on a value (a drag released, a key pressed)."),
    Scroll: wrenchEvent(Event, "The thumb is being dragged."),
    ...INPUT_EVENTS,
  },
} as const;

export const HSlider = defineClass("HSlider", {
  description: "A horizontal slider the user drags to a value between Min and Max.",
  extends: VisualControl,
  constructors: { new: made("hslider", "HSlider") },
  ...SLIDER,
});

export const hslider = control(HSlider, {
  type: "hslider",
  icon: "wrench-hslider",
  namePrefix: "HSlider",
  defaultSize: { width: 120, height: 20 },
  minSize: { width: 30, height: 14 },
  build: (_mode, props) => {
    const widget = new Slider(0, 0, 100, 1).fill().minW(0).m(0);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance<typeof HSlider>(
      widget,
      props,
      (values) => {
        const min = Number(values.min ?? 0);
        const max = Number(values.max ?? 100);
        widget
          .control({ min, max, step: Math.max(1, Number(values.smallChange ?? 1)) })
          .pageStep(Math.max(1, Number(values.largeChange ?? 10)))
          .value(Number(values.value ?? 0))
          .control({ enabled: values.enabled !== false });
        look(values);
      },
      (fire) => wireSliderEvents(widget, fire),
    );
  },
});
