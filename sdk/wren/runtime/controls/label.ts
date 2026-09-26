// Label — VB6's static text control, on the toolkit `Label`.

import { Label as LabelWidget, foregroundColor, transparentColor } from "../../../gui/toolkit.ts";
import { NAME, defineClass } from "../../bindings/define.ts";
import {
  MOUSE_EVENTS,
  VisualControl,
  boolProp,
  enumProp,
  made,
  textProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { literalCaption } from "../../../gui/internal/mnemonic.ts";
import { LABEL_ALIGNMENT, VERTICAL_ALIGNMENT, control, verticalAlignmentOf } from "./types.ts";

export const Label = defineClass("Label", {
  description: "Text the user reads: a caption, a result, an access key for the next control.",
  extends: VisualControl,
  constructors: { new: made("label", "Label") },
  props: {
    text: textProp(
      "Text",
      "The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.",
      { multiline: true, default: NAME },
    ),
    alignment: enumProp(
      "Alignment",
      "How the text's lines are aligned inside the label: left, right, centred, or justified to both edges.",
      LABEL_ALIGNMENT,
    ),
    verticalAlignment: enumProp(
      "VerticalAlignment",
      "Where the text sits between the label's top and bottom.",
      VERTICAL_ALIGNMENT,
      "top",
    ),

    useMnemonic: boolProp(
      "UseMnemonic",
      "Whether an & in the text marks an access key. Off shows every & as written.",
      true,
    ),
  },
  events: {
    Click: wrenchEvent(Event, "The user clicked the label."),
    DblClick: wrenchEvent(Event, "The user double-clicked the label."),
    ...MOUSE_EVENTS,
  },
});

export const label = control(Label, {
  type: "label",
  icon: "wrench-label",
  namePrefix: "Label",
  defaultSize: { width: 100, height: 20 },
  minSize: { width: 10, height: 10 },
  build: (mode, props) => {
    const widget = new LabelWidget().fill().overflow("hidden").preWrap().lineHeight(1.2);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let shown: string | null = null;
    return controlInstance<typeof Label>(
      widget,
      props,
      (values) => {
        const align = values.alignment;
        const caption = String(values.text ?? "");
        // UseMnemonic is on unless it was turned off.
        const use = values.useMnemonic !== false;
        const key = `${use ? 1 : 0}${caption}`;
        if (key !== shown) {
          shown = key;
          // Its access key needs labelFor (run-view points it at the next control).
          widget.text(use ? caption : literalCaption(caption));
        }
        widget
          .textAlign(
            align === "center" || align === "right" || align === "justify" ? align : "left",
          )
          .verticalAlignment(verticalAlignmentOf(values.verticalAlignment, "top"))
          .opacity(dimmed(values));
        if (mode === "run") widget.enabled(values.enabled !== false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        if (mode === "run") widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
});
