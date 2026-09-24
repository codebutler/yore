// CheckBox — an on/off option with a caption, on the toolkit `Checkbox`.

import { Checkbox, foregroundColor, transparentColor } from "../../../sdk/gui/toolkit.ts";
import { NAME, defineClass } from "../../wren/bindings/define.ts";
import {
  INPUT_EVENTS,
  VisualControl,
  boolProp,
  enumProp,
  made,
  textProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, pressKey } from "./instance.ts";
import { captionText } from "./mnemonic.ts";
import { VERTICAL_ALIGNMENT, control, verticalAlignmentOf } from "./types.ts";

export const CheckBox = defineClass("CheckBox", {
  description: "An on/off option with a caption.",
  extends: VisualControl,
  constructors: { new: made("checkbox", "CheckBox") },
  props: {
    text: textProp(
      "Text",
      "The text beside the box. An & before a letter makes it the access key.",
      { default: NAME },
    ),
    value: boolProp("Value", "Whether the box is checked."),
    verticalAlignment: enumProp(
      "VerticalAlignment",
      "Where the box and its caption sit between the control's top and bottom.",
      VERTICAL_ALIGNMENT,
      "middle",
    ),
  },
  events: {
    Click: wrenchEvent(Event, "The user checked or cleared the box."),
    ...INPUT_EVENTS,
  },
});

export const checkbox = control(CheckBox, {
  type: "checkbox",
  icon: "checkbox-on",
  namePrefix: "Check",
  defaultSize: { width: 120, height: 24 },
  minSize: { width: 16, height: 16 },
  mnemonic: true,
  build: (_mode, props) => {
    const widget = new Checkbox("").fill().items("center").overflow("hidden").nowrap();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let enabled = true;
    return controlInstance<typeof CheckBox>(
      widget,
      props,
      (values) => {
        widget
          .text(captionText(String(values.text ?? "")))
          .checked(values.value === true)
          .disabled(values.enabled === false)
          .verticalAlignment(verticalAlignmentOf(values.verticalAlignment, "middle"));
        enabled = values.enabled !== false;
        look(values);
      },
      (fire) => {
        widget.onChange((checked) => fire("Click", { value: checked }));
        const press = () => {
          if (!enabled) return;
          widget.focus();
          const next = !widget.isChecked();
          widget.checked(next);
          fire("Click", { value: next });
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
});
