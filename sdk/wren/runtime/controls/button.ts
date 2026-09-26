// Button — the push button (VB6's CommandButton, named for what it is), on
// the toolkit `Button` (the OS-standard face, so design and run paint
// identically in both themes).

import { Button as ButtonWidget, buttonColor, foregroundColor } from "../../../gui/toolkit.ts";
import { NAME, defineClass, prop } from "../../bindings/define.ts";
import { t } from "../../bindings/types.ts";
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
import { VERTICAL_ALIGNMENT, control, verticalAlignmentOf } from "./types.ts";

/** One per form: setting it on one button clears it on the others. */
const oneOnTheForm = (label: string, description: string) =>
  prop(t.bool, description, { design: { label, default: false, exclusive: true } });

export const Button = defineClass("Button", {
  description: "A push button: the user clicks it (or presses its access key) to act.",
  extends: VisualControl,
  constructors: { new: made("button", "Button") },
  props: {
    text: textProp(
      "Text",
      "The text displayed on the button. An & before a letter makes it the access key.",
      { default: NAME },
    ),
    default: oneOnTheForm(
      "Default",
      "Whether Enter clicks this button at run time (unless another button has the focus). One per form.",
    ),
    cancel: oneOnTheForm("Cancel", "Whether Escape clicks this button at run time. One per form."),
    verticalAlignment: enumProp(
      "VerticalAlignment",
      "Where the caption sits between the button's top and bottom.",
      VERTICAL_ALIGNMENT,
      "middle",
    ),
  },
  events: {
    Click: wrenchEvent(Event, "The button was clicked (or its key was pressed)."),
    ...INPUT_EVENTS,
  },
});

export const button = control(Button, {
  type: "button",
  icon: "wrench-button",
  namePrefix: "Button",
  defaultSize: { width: 100, height: 30 },
  minSize: { width: 20, height: 20 },
  build: (_mode, props) => {
    // A Button's dialog-chrome min-width would fight a 20px-wide control.
    const widget = new ButtonWidget().fill().minW(0).minH(0).overflow("hidden").nowrap();
    const look = appearance(widget, { foreground: foregroundColor(), background: buttonColor() });
    let caption: string | null = null;
    let aligned = false;
    return controlInstance<typeof Button>(
      widget,
      props,
      (values) => {
        // `enabled: false` must still LOOK disabled at design time — the capture
        // layer, not the control state, is what makes design-time children inert.
        const next = String(values.text ?? "");
        // An & marks the access key: the toolkit underlines it and Alt+it presses the button.
        if (next !== caption) widget.text((caption = next));
        widget.enabled(values.enabled !== false);
        const vertical = verticalAlignmentOf(values.verticalAlignment, "middle");
        // Middle is the native button's own centring; only the others ask.
        if (vertical !== "middle" || aligned) {
          widget.verticalAlignment(vertical);
          aligned = true;
        }
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        const activate = () => {
          if (!widget.isEnabled()) return;
          widget.focus();
          fire("Click");
        };
        return {
          activate,
          press: () => {
            if (widget.isEnabled()) fire("Click");
          },
          // A held Space or Enter (a KeyDown handler ran first) presses it.
          keyDefault: (sample) => (pressKey(sample, true) ? "replay" : "none"),
          applyKey: activate,
        };
      },
    );
  },
});
