// TextBox — an editable text field; `MultiLine` swaps the single-line
// `Input` for a `TextArea` inside the same host box, so the control keeps its
// place (and its retained wrapper) when the property flips.
//
// VerticalAlignment places a single line between the box's top and bottom.
// A native field always centres its line, so Top and Bottom move the field
// face (border, background) onto the host and let a bare one-line field sit
// where it is asked; Middle keeps the field filling the box. A multi-line
// box starts at the top and scrolls.

import {
  Box,
  Input,
  TextArea,
  foregroundColor,
  hexColor,
  inputColor,
  transparentColor,
} from "../../../sdk/gui/toolkit.ts";
import { NAME, defineClass } from "../../wren/bindings/define.ts";
import {
  INPUT_EVENTS,
  VisualControl,
  boolProp,
  enumProp,
  made,
  numProp,
  textProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { applyTextKey, textKeyDefault } from "./text-keys.ts";
import {
  ALIGNMENT,
  VERTICAL_ALIGNMENT,
  control,
  verticalAlignmentOf,
  type PropValue,
} from "./types.ts";
import { HEX_COLOR } from "./appearance.ts";

export const TextBox = defineClass("TextBox", {
  description: "An editable text field (one line, or several).",
  extends: VisualControl,
  constructors: { new: made("textbox", "TextBox") },
  props: {
    text: textProp("Text", "The text in the box.", { multiline: true, default: NAME }),
    alignment: enumProp("Alignment", "How the text is aligned inside the box.", ALIGNMENT),
    verticalAlignment: enumProp(
      "VerticalAlignment",
      "Where a single line of text sits between the box's top and bottom. A multi-line box starts at the top and scrolls.",
      VERTICAL_ALIGNMENT,
      "middle",
    ),
    multiline: boolProp("MultiLine", "Whether the box holds several lines."),
    password: boolProp(
      "PasswordChar",
      "Whether typed characters are hidden behind dots (a password field).",
    ),
    locked: boolProp("Locked", "Whether the text can be read but not edited."),
    maxLength: numProp("MaxLength", "The most characters allowed; 0 is no limit.", 0, { min: 0 }),
  },
  events: {
    Change: wrenchEvent(
      Event,
      "The user changed the text (typing, pasting, cutting). Setting text from code raises nothing.",
    ),
    Click: wrenchEvent(Event, "The user clicked in the box."),
    DblClick: wrenchEvent(Event, "The user double-clicked in the box."),
    ...INPUT_EVENTS,
  },
});

export const textbox = control(TextBox, {
  type: "textbox",
  icon: "text-box",
  namePrefix: "Text",
  defaultSize: { width: 120, height: 26 },
  minSize: { width: 20, height: 18 },
  build: (_mode, props) => {
    const host = new Box().fill().flexCol();
    let field: Input | TextArea | null = null;
    let multiline: boolean | null = null;
    let look: ((values: Readonly<Record<string, PropValue>>) => void) | null = null;
    let fire: ((event: string, changes?: Record<string, PropValue>) => void) | null = null;
    /** What a replayed key must respect (the field enforces it for typing). */
    const live = { locked: false, maxLength: 0 };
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
    return controlInstance<typeof TextBox>(
      host,
      props,
      (values) => {
        const lines = values.multiline === true;
        if (lines !== multiline) build(lines);
        const input = field!;
        const align = values.alignment;
        const max = Number(values.maxLength);
        live.locked = values.locked === true;
        live.maxLength = max > 0 ? max : 0;
        input
          .value(String(values.text ?? ""))
          .textAlign(align === "center" || align === "right" ? align : "left")
          .readOnly(values.locked === true)
          .disabled(values.enabled === false)
          .control({ maxLength: max > 0 ? max : undefined });
        if (input instanceof Input) input.type(values.password === true ? "password" : "text");
        look!(values);
        // A multi-line box fills the host whatever it says (it starts at the top).
        const vertical = lines ? "middle" : verticalAlignmentOf(values.verticalAlignment, "middle");
        const placed = vertical !== "middle";
        // Placed: the host wears the field's face; the field is one bare line.
        const back = values.backColor;
        host
          .justify(vertical === "bottom" ? "end" : vertical === "top" ? "start" : "center")
          .border(placed ? foregroundColor(0.35) : transparentColor(), placed ? 1 : 0)
          .boxBorder()
          .bg(
            !placed
              ? transparentColor()
              : typeof back === "string" && HEX_COLOR.test(back)
                ? hexColor(back)
                : inputColor(),
          );
        if (placed) input.noBorder().bg(transparentColor()).flexNone();
        else input.border(foregroundColor(0.35)).grow().minH(0);
      },
      (emit) => {
        fire = emit;
        return {
          focusTarget: () => field,
          keyDefault: (sample) => textKeyDefault(sample, multiline === true),
          applyKey: (sample) => {
            const input = field;
            if (!input || live.locked) return;
            const was = input.getValue();
            const edit = applyTextKey(sample.key, was, input.getSelection());
            if (!edit) return;
            if (
              live.maxLength > 0 &&
              edit.value.length > live.maxLength &&
              edit.value.length > was.length
            )
              return;
            input.editValue(edit.value, edit.caret);
          },
        };
      },
    );
  },
});
