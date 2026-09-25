// RadioButton — one of a set of exclusive options (VB6's OptionButton), on
// the toolkit `Radio`. The RadioButtons in one container (the form, a
// GroupBox, a PictureBox) are one set: the run view passes that container's
// group. At design time each one is its own native group so the designer
// shows exactly the stored `Value`s; the form model keeps them exclusive.

import { Radio, foregroundColor, transparentColor } from "../../../sdk/gui/toolkit.ts";
import { NAME, defineClass, prop } from "../../wren/bindings/define.ts";
import { t } from "../../wren/bindings/types.ts";
import {
  INPUT_EVENTS,
  VisualControl,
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

export const RadioButton = defineClass("RadioButton", {
  description: "One of a set of exclusive options: the RadioButtons in one container are one set.",
  extends: VisualControl,
  constructors: { new: made("radio", "RadioButton") },
  props: {
    text: textProp(
      "Text",
      "The text beside the button. An & before a letter makes it the access key.",
      { default: NAME },
    ),
    value: prop(
      t.bool,
      "Whether this option is the chosen one. Choosing it clears the others in its container.",
      { design: { label: "Value", default: false, exclusive: "container" } },
    ),
    verticalAlignment: enumProp(
      "VerticalAlignment",
      "Where the button and its caption sit between the control's top and bottom.",
      VERTICAL_ALIGNMENT,
      "middle",
    ),
  },
  events: {
    Click: wrenchEvent(Event, "The user chose this option."),
    ...INPUT_EVENTS,
  },
});

export const radio = control(RadioButton, {
  type: "radio",
  icon: "wrench-radio",
  namePrefix: "Radio",
  defaultSize: { width: 120, height: 24 },
  minSize: { width: 16, height: 16 },
  mnemonic: true,
  build: (mode, props, context) => {
    const widget = new Radio(false)
      .group(
        mode === "run"
          ? (context?.group ?? "wrench-form")
          : `wrench-design-${Math.random().toString(36).slice(2, 10)}`,
      )
      .fill()
      .items("center")
      .overflow("hidden")
      .nowrap();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let enabled = true;
    return controlInstance<typeof RadioButton>(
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
        widget.onChange((checked) => {
          if (checked) fire("Click", { value: true });
        });
        const press = () => {
          if (!enabled) return;
          widget.focus();
          widget.checked(true);
          fire("Click", { value: true });
        };
        return {
          activate: press,
          // A held Space (a KeyDown handler ran first) chooses it.
          keyDefault: (sample) => (pressKey(sample, false) ? "replay" : "none"),
          applyKey: press,
        };
      },
    );
  },
});
