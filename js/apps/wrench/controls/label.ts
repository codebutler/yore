// Label — VB6's static text control, on the toolkit `Label`.

import { Label, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import {
  COMMON_PROPS,
  alignmentSpec,
  captionSpec,
  commonDefaults,
  type ControlType,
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
    captionSpec("The text displayed in the label. Line breaks are kept.", true),
    alignmentSpec("How the caption is aligned inside the label."),
  ],
  events: [{ name: "Click", params: [] }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name, alignment: "left" }),
  build: (mode, props) => {
    const widget = new Label().fill().overflow("hidden").preWrap().lineHeight(1.2);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance(
      widget,
      props,
      (values) => {
        const align = values.alignment;
        widget
          .text(String(values.caption ?? ""))
          .textAlign(align === "center" || align === "right" ? align : "left")
          .opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (fire) => widget.onClick(() => fire("Click")),
    );
  },
};
