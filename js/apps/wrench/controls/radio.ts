// RadioButton — one of a set of exclusive options (VB6's OptionButton), on
// the toolkit `Radio`. In v1 every RadioButton on a form is one set (F8's
// containers will group them per Frame). At design time each one is its own
// native group so the designer shows exactly the stored `Value`s; the form
// model keeps them exclusive.

import { Radio, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import {
  COMMON_PROPS,
  booleanSpec,
  captionSpec,
  commonDefaults,
  type ControlType,
} from "./types.ts";

export const radio: ControlType = {
  type: "radio",
  label: "RadioButton",
  icon: "wrench-radio",
  namePrefix: "Radio",
  defaultSize: { width: 120, height: 24 },
  minSize: { width: 16, height: 16 },
  props: [
    ...COMMON_PROPS,
    captionSpec("The text beside the button."),
    booleanSpec(
      "value",
      "Value",
      "Whether this option is the chosen one. Choosing it clears the others on the form.",
    ),
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name, value: false }),
  build: (mode, props) => {
    const widget = new Radio(false)
      .group(
        mode === "run" ? "wrench-form" : `wrench-design-${Math.random().toString(36).slice(2, 10)}`,
      )
      .fill()
      .items("center")
      .overflow("hidden")
      .nowrap();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance(
      widget,
      props,
      (values) => {
        widget
          .text(String(values.caption ?? ""))
          .checked(values.value === true)
          .disabled(values.enabled === false)
          .opacity(mode === "run" && values.visible === false ? 0 : 1);
        look(values);
      },
      (fire) =>
        widget.onChange((checked) => {
          if (checked) fire("Click", [], { value: true });
        }),
    );
  },
};
