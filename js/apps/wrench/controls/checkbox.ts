// CheckBox — an on/off option with a caption, on the toolkit `Checkbox`.

import { Checkbox, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import {
  COMMON_PROPS,
  booleanSpec,
  captionSpec,
  commonDefaults,
  type ControlType,
} from "./types.ts";

export const checkbox: ControlType = {
  type: "checkbox",
  label: "CheckBox",
  icon: "checkbox-on",
  namePrefix: "Check",
  defaultSize: { width: 120, height: 24 },
  minSize: { width: 16, height: 16 },
  props: [
    ...COMMON_PROPS,
    captionSpec("The text beside the box."),
    booleanSpec("value", "Value", "Whether the box is checked."),
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name, value: false }),
  build: (mode, props) => {
    const widget = new Checkbox("").fill().items("center").overflow("hidden").nowrap();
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
      (fire) => widget.onChange((checked) => fire("Click", [], { value: checked })),
    );
  },
};
