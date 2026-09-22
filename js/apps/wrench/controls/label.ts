// Label — VB6's static text control, on the toolkit `Label`.

import { Label, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import {
  COMMON_PROPS,
  type ControlInstance,
  type ControlMode,
  type ControlType,
  type PropValue,
} from "./types.ts";

export const label: ControlType = {
  type: "label",
  label: "Label",
  icon: "wrench-label",
  namePrefix: "Label",
  defaultSize: { width: 100, height: 20 },
  minSize: { width: 10, height: 10 },
  props: [
    ...COMMON_PROPS,
    {
      key: "caption",
      label: "Caption",
      kind: "text",
      category: "Appearance",
      description: "The text displayed in the label.",
    },
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ caption: name, enabled: true, visible: true }),
  build: (mode, props) => instance(mode, props),
};

function instance(mode: ControlMode, props: Readonly<Record<string, PropValue>>): ControlInstance {
  const widget = new Label()
    .fill()
    .overflow("hidden")
    .nowrap()
    .lineHeight(1.2)
    .color(foregroundColor());
  const values: Record<string, PropValue> = { ...props };
  const handlers = new Map<string, (args: PropValue[]) => void>();
  widget.onClick(() => handlers.get("Click")?.([]));
  const paint = () => {
    // Design time shows every control (VB6 does); only a run hides `visible: false`.
    const hidden = mode === "run" && values.visible === false;
    widget
      .text(String(values.caption ?? ""))
      .opacity(hidden ? 0 : values.enabled === false ? 0.5 : 1);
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
