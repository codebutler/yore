// Button — the push button (VB6's CommandButton, named for what it is), on
// the toolkit `Button` (the OS-standard face, so design and run paint
// identically in both themes).

import { Button, buttonColor, foregroundColor } from "../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, pressKey } from "./instance.ts";
import { paintCaption } from "./mnemonic.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  booleanSpec,
  textSpec,
  commonDefaults,
  type ControlType,
} from "./types.ts";

export const button: ControlType = {
  type: "button",
  label: "Button",
  icon: "wrench-button",
  namePrefix: "Button",
  defaultSize: { width: 100, height: 30 },
  minSize: { width: 20, height: 20 },
  props: [
    ...COMMON_PROPS,
    textSpec("The text displayed on the button. An & before a letter makes it the access key."),
    {
      ...booleanSpec(
        "default",
        "Default",
        "Whether Enter clicks this button at run time (unless another button has the focus). One per form.",
      ),
      exclusive: true,
    },
    {
      ...booleanSpec(
        "cancel",
        "Cancel",
        "Whether Escape clicks this button at run time. One per form.",
      ),
      exclusive: true,
    },
  ],
  mnemonic: true,
  events: [
    { name: "Click", params: [], description: "The button was clicked (or its key was pressed)." },
    ...INPUT_EVENTS,
  ],
  defaultProps: (name) => ({
    ...commonDefaults(name),
    text: name,
    default: false,
    cancel: false,
  }),
  build: (_mode, props) => {
    // A Button's dialog-chrome min-width would fight a 20px-wide control.
    const widget = new Button().fill().minW(0).minH(0).overflow("hidden").nowrap();
    const look = appearance(widget, { foreground: foregroundColor(), background: buttonColor() });
    let caption: string | null = null;
    return controlInstance(
      widget,
      props,
      (values) => {
        // `enabled: false` must still LOOK disabled at design time — the capture
        // layer, not the control state, is what makes design-time children inert.
        const next = String(values.text ?? "");
        if (next !== caption) paintCaption(widget, (caption = next));
        widget.disabled(values.enabled === false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        const activate = () => {
          if (widget.isDisabled()) return;
          widget.focus();
          fire("Click");
        };
        return {
          activate,
          press: () => {
            if (!widget.isDisabled()) fire("Click");
          },
          // A held Space or Enter (a KeyDown handler ran first) presses it.
          keyDefault: (sample) => (pressKey(sample, true) ? "replay" : "none"),
          applyKey: activate,
        };
      },
    );
  },
};
