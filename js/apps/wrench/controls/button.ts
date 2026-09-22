// Button — the push button (VB6's CommandButton, named for what it is), on
// the toolkit `Button` (the OS-standard face, so design and run paint
// identically in both themes).

import { Button, buttonColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { COMMON_PROPS, captionSpec, commonDefaults, type ControlType } from "./types.ts";

export const button: ControlType = {
  type: "button",
  label: "Button",
  icon: "wrench-button",
  namePrefix: "Button",
  defaultSize: { width: 100, height: 30 },
  minSize: { width: 20, height: 20 },
  props: [...COMMON_PROPS, captionSpec("The text displayed on the button.")],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name }),
  build: (mode, props) => {
    // A Button's dialog-chrome min-width would fight a 20px-wide control.
    const widget = new Button().fill().minW(0).minH(0).overflow("hidden").nowrap();
    const look = appearance(widget, { foreground: foregroundColor(), background: buttonColor() });
    return controlInstance(
      widget,
      props,
      (values) => {
        // `enabled: false` must still LOOK disabled at design time — the capture
        // layer, not the control state, is what makes design-time children inert.
        widget
          .text(String(values.caption ?? ""))
          .disabled(values.enabled === false)
          .opacity(mode === "run" && values.visible === false ? 0 : 1);
        look(values);
      },
      (fire) => widget.onClick(() => fire("Click")),
    );
  },
};
