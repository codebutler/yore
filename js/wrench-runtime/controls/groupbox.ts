// GroupBox — a captioned frame around related controls (VB6's Frame), on the
// toolkit `Fieldset` + `Legend`. A container (F8): controls drawn into it are
// its children, and its RadioButtons are one set.

import {
  Fieldset,
  Legend,
  foregroundColor,
  transparentColor,
} from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { captionText } from "./mnemonic.ts";
import {
  COMMON_PROPS,
  MOUSE_EVENTS,
  captionSpec,
  commonDefaults,
  type ControlType,
} from "./types.ts";

export const groupbox: ControlType = {
  type: "groupbox",
  label: "GroupBox",
  icon: "wrench-groupbox",
  namePrefix: "Group",
  defaultSize: { width: 160, height: 100 },
  minSize: { width: 30, height: 30 },
  props: [...COMMON_PROPS, captionSpec("The title on the frame's top edge.")],
  events: [
    { name: "Click", params: [], description: "The user clicked the frame." },
    { name: "DblClick", params: [], description: "The user double-clicked the frame." },
    ...MOUSE_EVENTS,
  ],
  visual: true,
  container: true,
  defaultProps: (name) => ({ ...commonDefaults(name), caption: name }),
  build: (_mode, props) => {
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
    return controlInstance(
      widget,
      props,
      (values) => {
        legend.text(captionText(String(values.caption ?? "")));
        widget.opacity(dimmed(values));
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
};
