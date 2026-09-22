// Button — the push button (VB6's CommandButton, named for what it is), on
// the toolkit `Button` (the OS-standard face, so design and run paint
// identically in both themes).

import { Button, buttonColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { applyAppearance } from "./appearance.ts";
import {
  COMMON_PROPS,
  commonDefaults,
  type ControlInstance,
  type ControlMode,
  type ControlType,
  type PropValue,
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
    {
      key: "caption",
      label: "Caption",
      kind: "text",
      category: "Appearance",
      description: "The text displayed on the button.",
    },
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => commonDefaults(name),
  build: (mode, props) => instance(mode, props),
};

function instance(mode: ControlMode, props: Readonly<Record<string, PropValue>>): ControlInstance {
  // A Button's dialog-chrome min-width would fight a 20px-wide control.
  const widget = new Button().fill().minW(0).minH(0).overflow("hidden").nowrap();
  const values: Record<string, PropValue> = { ...props };
  const handlers = new Map<string, (args: PropValue[]) => void>();
  widget.onClick(() => handlers.get("Click")?.([]));
  const paint = () => {
    // `enabled: false` must still LOOK disabled at design time — the capture
    // layer, not the control state, is what makes design-time children inert.
    widget
      .text(String(values.caption ?? ""))
      .disabled(values.enabled === false)
      .opacity(mode === "run" && values.visible === false ? 0 : 1);
    applyAppearance(widget, values, { foreground: foregroundColor(), background: buttonColor() });
  };
  paint();
  return {
    widget,
    set: (key, value) => {
      values[key] = value;
      paint();
    },
    get: (key) => values[key] ?? null,
    on: (event, fire) => {
      handlers.set(event, fire);
    },
    dispose: () => widget.dispose(),
  };
}
