// HSlider — a horizontal value slider (VB6's HScrollBar, which VB programs
// used as one), on the toolkit `Slider`.

import { Slider, transparentColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  commonDefaults,
  numberSpec,
  type ControlType,
  type PropValue,
} from "./types.ts";

/** Scroll is the provisional stream (a drag, and each key). Change is the
 *  commit: once when the drag is released, and once after each key. Change
 *  is the default event, so a `*_Change` handler has to see that commit.
 *  Both write the position back, so `Value` reads what the user sees. */
export function wireSliderEvents(
  widget: Slider,
  fire: (event: string, args?: PropValue[], changes?: Record<string, PropValue>) => void,
): void {
  widget.onInput((value) => fire("Scroll", [], { value }));
  widget.onChangeEvent((event) => fire("Change", [], { value: Number(event.value) }));
}

export const SLIDER_PROPS = [
  numberSpec("value", "Value", "The current position, between Min and Max."),
  numberSpec("min", "Min", "The value at the start of the track."),
  numberSpec("max", "Max", "The value at the end of the track."),
  numberSpec("smallChange", "SmallChange", "How far one arrow key moves it.", {
    min: 1,
  }),
  numberSpec("largeChange", "LargeChange", "How far one Page key moves it.", {
    min: 1,
  }),
];

export const hslider: ControlType = {
  type: "hslider",
  label: "HSlider",
  icon: "wrench-hslider",
  namePrefix: "HSlider",
  defaultSize: { width: 120, height: 20 },
  minSize: { width: 30, height: 14 },
  props: [...COMMON_PROPS, ...SLIDER_PROPS],
  events: [
    {
      name: "Change",
      params: [],
      description: "The value settled (a drag released, a key pressed, or Value set in code).",
    },
    { name: "Scroll", params: [], description: "The thumb is being dragged." },
    ...INPUT_EVENTS,
  ],
  firesOnSet: [{ prop: "value", event: "Change" }],
  visual: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    value: 0,
    min: 0,
    max: 100,
    smallChange: 1,
    largeChange: 10,
  }),
  build: (_mode, props) => {
    const widget = new Slider(0, 0, 100, 1).fill().minW(0).m(0);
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
};
