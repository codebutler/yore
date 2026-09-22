// GroupBox — a captioned frame around related controls (VB6's Frame), on the
// toolkit `Fieldset` + `Legend`. Visual only in v1: controls drawn over it are
// not its children until F8 brings real containers.

import {
  Fieldset,
  Legend,
  foregroundColor,
  transparentColor,
} from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { COMMON_PROPS, captionSpec, commonDefaults, type ControlType } from "./types.ts";

export const groupbox: ControlType = {
  type: "groupbox",
  label: "GroupBox",
  icon: "wrench-groupbox",
  namePrefix: "Group",
  defaultSize: { width: 160, height: 100 },
  minSize: { width: 30, height: 30 },
  props: [...COMMON_PROPS, captionSpec("The title on the frame's top edge.")],
  events: [],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name }),
  build: (mode, props) => {
    const legend = new Legend().padX(4);
    const widget = new Fieldset()
      .fill()
      .m(0)
      .padX(8)
      .padY(4)
      .boxBorder()
      .border(foregroundColor(0.35))
      .child(legend);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance(widget, props, (values) => {
      legend.text(String(values.caption ?? ""));
      widget.opacity(
        mode === "run" && values.visible === false ? 0 : values.enabled === false ? 0.5 : 1,
      );
      look(values);
    });
  },
};
