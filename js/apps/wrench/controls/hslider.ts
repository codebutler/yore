// HSlider — a horizontal value slider (VB6's HScrollBar, which VB programs
// used as one), on the toolkit `Slider`.

import { Slider, transparentColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { COMMON_PROPS, commonDefaults, numberSpec, type ControlType } from "./types.ts";

/** Scroll is the provisional stream (a drag, and each key). Change is the
 *  commit: once when the drag is released, and once after each key. Change
 *  is the default event, so a `*_Change` handler has to see that commit. */
export function wireSliderEvents(widget: Slider, fire: (event: string) => void): void {
  widget.onInput(() => fire("Scroll"));
  widget.onChangeEvent(() => fire("Change"));
}

export const SLIDER_PROPS = [
  numberSpec("value", "Value", "Misc", "The current position, between Min and Max."),
  numberSpec("min", "Min", "Behavior", "The value at the start of the track."),
  numberSpec("max", "Max", "Behavior", "The value at the end of the track."),
  numberSpec("smallChange", "SmallChange", "Behavior", "How far one arrow key moves it.", {
    min: 1,
  }),
  numberSpec("largeChange", "LargeChange", "Behavior", "How far one Page key moves it.", {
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
    { name: "Change", params: [] },
    { name: "Scroll", params: [] },
  ],
  visual: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    value: 0,
    min: 0,
    max: 100,
    smallChange: 1,
    largeChange: 10,
  }),
  build: (mode, props) => {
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
          .value(Number(values.value ?? 0))
          .control({ enabled: values.enabled !== false })
          .opacity(mode === "run" && values.visible === false ? 0 : 1);
        look(values);
      },
      (fire) => wireSliderEvents(widget, fire),
    );
  },
};
