// GroupBox — a captioned frame around related controls (VB6's Frame), on the
// toolkit `Fieldset` + `Legend`. A container (F8): controls drawn into it are
// its children, and its RadioButtons are one set.

import { Fieldset, Legend, foregroundColor, transparentColor } from "../../../sdk/gui/toolkit.ts";
import { NAME, defineClass } from "../../wren/bindings/define.ts";
import {
  ADD_METHOD,
  MOUSE_EVENTS,
  VisualControl,
  made,
  textProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { captionText } from "./mnemonic.ts";
import { control } from "./types.ts";

export const GroupBox = defineClass("GroupBox", {
  description: "A captioned frame around related controls; its RadioButtons are one set.",
  extends: VisualControl,
  constructors: { new: made("groupbox", "GroupBox") },
  props: { text: textProp("Text", "The title on the frame's top edge.", { default: NAME }) },
  methods: ADD_METHOD,
  events: {
    Click: wrenchEvent(Event, "The user clicked the frame."),
    DblClick: wrenchEvent(Event, "The user double-clicked the frame."),
    ...MOUSE_EVENTS,
  },
});

export const groupbox = control(GroupBox, {
  type: "groupbox",
  icon: "wrench-groupbox",
  namePrefix: "Group",
  defaultSize: { width: 160, height: 100 },
  minSize: { width: 30, height: 30 },
  mnemonic: true,
  container: true,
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
    return controlInstance<typeof GroupBox>(
      widget,
      props,
      (values) => {
        legend.text(captionText(String(values.text ?? "")));
        widget.opacity(dimmed(values));
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
});
