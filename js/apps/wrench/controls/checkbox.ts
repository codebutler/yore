// CheckBox — an on/off option with a caption, on the toolkit `Checkbox`.

import { Checkbox, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { captionText } from "./mnemonic.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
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
    captionSpec("The text beside the box. An & before a letter makes it the access key."),
    booleanSpec("value", "Value", "Whether the box is checked."),
  ],
  events: [
    {
      name: "Click",
      params: [],
      description: "The box was checked or cleared (by the user or by code).",
    },
    ...INPUT_EVENTS,
  ],
  firesOnSet: [{ prop: "value", event: "Click" }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name, value: false }),
  build: (_mode, props) => {
    const widget = new Checkbox("").fill().items("center").overflow("hidden").nowrap();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let enabled = true;
    return controlInstance(
      widget,
      props,
      (values) => {
        widget
          .text(captionText(String(values.caption ?? "")))
          .checked(values.value === true)
          .disabled(values.enabled === false);
        enabled = values.enabled !== false;
        look(values);
      },
      (fire) => {
        widget.onChange((checked) => fire("Click", [], { value: checked }));
        return {
          activate: () => {
            if (!enabled) return;
            widget.focus();
            const next = !widget.isChecked();
            widget.checked(next);
            fire("Click", [], { value: next });
          },
        };
      },
    );
  },
};
