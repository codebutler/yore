// GroupBox — a captioned frame around related controls (VB6's Frame), on the
// toolkit `Fieldset` + `Legend`. A container (F8): controls drawn into it are
// its children, and its RadioButtons are one set.

import {
  GroupBox as GroupBoxWidget,
  foregroundColor,
  transparentColor,
} from "../../../gui/toolkit.ts";
import { NAME, defineClass } from "../../bindings/define.ts";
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
import { controlInstance } from "./instance.ts";
import { captionText } from "../../../gui/internal/mnemonic.ts";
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
  container: true,
  build: (_mode, props) => {
    // The toolkit's GroupBox: its frame is a face, and the controls it holds
    // sit on it from its top-left; its Click is a press on the box itself.
    const widget = new GroupBoxWidget().fill();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    return controlInstance<typeof GroupBox>(
      widget,
      props,
      (values) => {
        widget.title(captionText(String(values.text ?? ""))).enabled(values.enabled !== false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
});
