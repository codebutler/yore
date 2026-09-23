// VSlider — a vertical value slider (VB6's VScrollBar, used as one), on the
// toolkit `Slider` stood up with `.vertical()`. Min is at the BOTTOM, as a
// fader reads; VB6's VScrollBar put Min at the top (see the plan's I13
// decisions). Arrow keys mean what they mean on HSlider: Up/Right increase.

import { Slider, transparentColor, foregroundColor } from "../../../sdk/gui/toolkit.ts";
import { defineClass } from "../../wren/bindings/define.ts";
import { VisualControl, made } from "../model/control.ts";
import { appearance } from "./appearance.ts";
import { SLIDER, wireSliderEvents } from "./hslider.ts";
import { controlInstance } from "./instance.ts";
import { control } from "./types.ts";

export const VSlider = defineClass("VSlider", {
  description:
    "A vertical slider (Min at the bottom) the user drags to a value between Min and Max.",
  extends: VisualControl,
  constructors: { new: made("vslider", "VSlider") },
  ...SLIDER,
});

export const vslider = control(VSlider, {
  type: "vslider",
  icon: "wrench-vslider",
  namePrefix: "VSlider",
  defaultSize: { width: 20, height: 120 },
  minSize: { width: 14, height: 30 },
  build: (_mode, props) => {
    const widget = new Slider(0, 0, 100, 1).vertical().fill().minH(0).m(0);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance<typeof VSlider>(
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
