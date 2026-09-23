// TextBox — an editable text field; `MultiLine` swaps the single-line
// `Input` for a `TextArea` inside the same host box, so the control keeps its
// place (and its retained wrapper) when the property flips.

import { Box, Input, TextArea, foregroundColor, inputColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  alignmentSpec,
  booleanSpec,
  commonDefaults,
  numberSpec,
  type ControlType,
  type PropValue,
} from "./types.ts";

export const textbox: ControlType = {
  type: "textbox",
  label: "TextBox",
  icon: "text-box",
  namePrefix: "Text",
  defaultSize: { width: 120, height: 26 },
  minSize: { width: 20, height: 18 },
  props: [
    ...COMMON_PROPS,
    {
      key: "text",
      label: "Text",
      kind: "multiline",
      description: "The text in the box.",
    },
    alignmentSpec("How the text is aligned inside the box."),
    booleanSpec("multiline", "MultiLine", "Whether the box holds several lines."),
    booleanSpec(
      "password",
      "PasswordChar",
      "Whether typed characters are hidden behind dots (a password field).",
    ),
    booleanSpec("locked", "Locked", "Whether the text can be read but not edited."),
    numberSpec("maxLength", "MaxLength", "The most characters allowed; 0 is no limit.", {
      min: 0,
    }),
  ],
  events: [
    {
      name: "Change",
      params: [],
      description: "The text changed (typed by the user, or set in code).",
    },
    { name: "Click", params: [], description: "The user clicked in the box." },
    { name: "DblClick", params: [], description: "The user double-clicked in the box." },
    ...INPUT_EVENTS,
  ],
  firesOnSet: [{ prop: "text", event: "Change" }],
  visual: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    text: name,
    alignment: "left",
    multiline: false,
    password: false,
    locked: false,
    maxLength: 0,
  }),
  build: (_mode, props) => {
    const host = new Box().fill().flexCol();
    let field: Input | TextArea | null = null;
    let multiline: boolean | null = null;
    let look: ((values: Readonly<Record<string, PropValue>>) => void) | null = null;
    let fire: ((event: string, changes?: Record<string, PropValue>) => void) | null = null;
    const build = (lines: boolean) => {
      field?.dispose();
      const next: Input | TextArea = lines
        ? new TextArea().grow().minH(0).resizable("none")
        : new Input({ bare: true }).grow().minH(0);
      next.w("100%").boxBorder().border(foregroundColor(0.35)).padX(4);
      next.onInput((value) => fire?.("Change", { text: value }));
      next.onClick(() => fire?.("Click"));
      next.onDoubleClick(() => fire?.("DblClick"));
      look = appearance(next, { foreground: foregroundColor(), background: inputColor() });
      host.replaceChildren([next]);
      field = next;
      multiline = lines;
    };
    return controlInstance(
      host,
      props,
      (values) => {
        const lines = values.multiline === true;
        if (lines !== multiline) build(lines);
        const input = field!;
        const align = values.alignment;
        const max = Number(values.maxLength);
        input
          .value(String(values.text ?? ""))
          .textAlign(align === "center" || align === "right" ? align : "left")
          .readOnly(values.locked === true)
          .disabled(values.enabled === false)
          .control({ maxLength: max > 0 ? max : undefined });
        if (input instanceof Input) input.type(values.password === true ? "password" : "text");
        look!(values);
      },
      (emit) => {
        fire = (event, changes) => emit(event, [], changes);
        return { focusTarget: () => field };
      },
    );
  },
};
