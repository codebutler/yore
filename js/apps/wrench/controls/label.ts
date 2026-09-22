// Label — VB6's static text control, on the toolkit `Label`.

import { Label, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { applyAppearance } from "./appearance.ts";
import {
  COMMON_PROPS,
  commonDefaults,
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
      kind: "multiline",
      category: "Appearance",
      description: "The text displayed in the label. Line breaks are kept.",
    },
    {
      key: "alignment",
      label: "Alignment",
      kind: "enum",
      category: "Appearance",
      description: "How the caption is aligned inside the label.",
      options: [
        { value: "left", label: "0 - Left Justify" },
        { value: "right", label: "1 - Right Justify" },
        { value: "center", label: "2 - Center" },
      ],
    },
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), alignment: "left" }),
  build: (mode, props) => instance(mode, props),
};

function instance(mode: ControlMode, props: Readonly<Record<string, PropValue>>): ControlInstance {
  const widget = new Label().fill().overflow("hidden").preWrap().lineHeight(1.2);
  const values: Record<string, PropValue> = { ...props };
  const handlers = new Map<string, (args: PropValue[]) => void>();
  widget.onClick(() => handlers.get("Click")?.([]));
  const paint = () => {
    // Design time shows every control (VB6 does); only a run hides `visible: false`.
    const hidden = mode === "run" && values.visible === false;
    const align = values.alignment;
    widget
      .text(String(values.caption ?? ""))
      .textAlign(align === "center" || align === "right" ? align : "left")
      .opacity(hidden ? 0 : values.enabled === false ? 0.5 : 1);
    applyAppearance(widget, values, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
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
