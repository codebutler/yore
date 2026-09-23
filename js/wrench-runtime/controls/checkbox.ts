// CheckBox — an on/off option with a caption, on the toolkit `Checkbox`.

import { Checkbox, foregroundColor, transparentColor } from "../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, pressKey } from "./instance.ts";
import { captionText } from "./mnemonic.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  booleanSpec,
  textSpec,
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
    textSpec("The text beside the box. An & before a letter makes it the access key."),
    booleanSpec("value", "Value", "Whether the box is checked."),
  ],
  mnemonic: true,
  events: [
    {
      name: "Click",
      params: [],
      description: "The user checked or cleared the box.",
    },
    ...INPUT_EVENTS,
  ],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), text: name, value: false }),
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
          .text(captionText(String(values.text ?? "")))
          .checked(values.value === true)
          .disabled(values.enabled === false);
        enabled = values.enabled !== false;
        look(values);
      },
      (fire) => {
        widget.onChange((checked) => fire("Click", [], { value: checked }));
        const press = () => {
          if (!enabled) return;
          widget.focus();
          const next = !widget.isChecked();
          widget.checked(next);
          fire("Click", [], { value: next });
        };
        return {
          activate: press,
          // A held Space (a KeyDown handler ran first) ticks it.
          keyDefault: (sample) => (pressKey(sample, false) ? "replay" : "none"),
          applyKey: press,
        };
      },
    );
  },
};
