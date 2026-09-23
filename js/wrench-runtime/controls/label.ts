// Label — VB6's static text control, on the toolkit `Label`.

import { Label, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { paintCaption } from "./mnemonic.ts";
import {
  COMMON_PROPS,
  MOUSE_EVENTS,
  alignmentSpec,
  booleanSpec,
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
    captionSpec(
      "The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.",
      true,
    ),
    alignmentSpec("How the caption is aligned inside the label."),
    booleanSpec(
      "useMnemonic",
      "UseMnemonic",
      "Whether an & in the caption marks an access key. Off shows every & as written.",
    ),
  ],
  events: [
    { name: "Click", params: [], description: "The user clicked the label." },
    { name: "DblClick", params: [], description: "The user double-clicked the label." },
    { name: "Change", params: [], description: "Code set the caption to something new." },
    ...MOUSE_EVENTS,
  ],
  firesOnSet: [{ prop: "caption", event: "Change" }],
  accessKeyFocusesNext: true,
  visual: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    caption: name,
    alignment: "left",
    useMnemonic: true,
  }),
  build: (mode, props) => {
    const widget = new Label().fill().overflow("hidden").preWrap().lineHeight(1.2);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let shown: string | null = null;
    return controlInstance(
      widget,
      props,
      (values) => {
        const align = values.alignment;
        const caption = String(values.caption ?? "");
        // Older files have no UseMnemonic: they read as on (VB6's default).
        const use = values.useMnemonic !== false;
        const key = `${use ? 1 : 0}${caption}`;
        if (key !== shown) {
          shown = key;
          paintCaption(widget, caption, use);
        }
        widget
          .textAlign(align === "center" || align === "right" ? align : "left")
          .opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        if (mode === "run") widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
};
