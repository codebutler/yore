// VSlider — a vertical value slider (VB6's VScrollBar, used as one), on the
// toolkit `Slider` stood up with `.vertical()`. Min is at the BOTTOM, as a
// fader reads; VB6's VScrollBar put Min at the top (see the plan's I13
// decisions). Arrow keys mean what they mean on HSlider: Up/Right increase.

import { Slider, transparentColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { SLIDER_PROPS, wireSliderEvents } from "./hslider.ts";
import { controlInstance } from "./instance.ts";
import { COMMON_PROPS, INPUT_EVENTS, commonDefaults, type ControlType } from "./types.ts";

export const vslider: ControlType = {
  type: "vslider",
  label: "VSlider",
  icon: "wrench-vslider",
  namePrefix: "VSlider",
  defaultSize: { width: 20, height: 120 },
  minSize: { width: 14, height: 30 },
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
    const widget = new Slider(0, 0, 100, 1).vertical().fill().minH(0).m(0);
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
