// Dialog bodies a running form shows as sheets — UI only. runtime.ts decides
// what to ask and what the answer means; these build the widgets inside the
// system dialog (js/dialog.ts customDialog): MsgBox's icon + text, and
// CommonDialog's Color and Font pickers over the toolkit's own ColorPicker
// panel and the font families the Properties window offers.

import {
  Box,
  Checkbox,
  ColorPickerPanel,
  FormRow,
  Icon,
  Input,
  Label,
  Select,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { FONT_FAMILIES } from "./controls/appearance.ts";

type UiEnvironment = ReturnType<Window["requireEnvironment"]>;

/** MsgBox's body: the icon (when there is one) beside the prompt. */
export function messageBody(prompt: string, icon: string | null): Box {
  const text = new Label(prompt).preWrap().maxW(420);
  const row = new Box().flexRow().items("start").gap(12);
  if (icon) row.child(new Icon(icon).size(32).flexNone());
  return row.child(text);
}

/** CommonDialog.showColor's body. `value()` is the colour last picked. */
export function colorBody(
  initial: string,
  environment: UiEnvironment,
): { body: Box; value: () => string } {
  let current = initial;
  const panel = new ColorPickerPanel({ value: initial, environment }).onChange((change) => {
    if (change.phase !== "cancel") current = change.value;
  });
  return { body: new Box().child(panel), value: () => current };
}

export interface FontChoice {
  readonly fontName: string;
  readonly fontSize: number;
  readonly fontBold: boolean;
  readonly fontItalic: boolean;
  readonly fontUnderline: boolean;
}

/** CommonDialog.showFont's body: face, size, and the three styles. */
export function fontBody(initial: FontChoice): { body: Box; value: () => FontChoice } {
  const face = new Select(FONT_FAMILIES.map((f) => ({ value: f.value, label: f.label })))
    .value(initial.fontName)
    .w(200);
  const size = new Input().value(String(initial.fontSize)).w(70);
  const bold = new Checkbox("Bold", initial.fontBold);
  const italic = new Checkbox("Italic", initial.fontItalic);
  const underline = new Checkbox("Underline", initial.fontUnderline);
  const body = new Box()
    .flexCol()
    .gap(8)
    .children([
      new FormRow("Font:", face, { labelWidth: 60 }),
      new FormRow("Size:", size, { labelWidth: 60 }),
      new Box().flexRow().gap(12).children([bold, italic, underline]),
    ]);
  return {
    body,
    value: () => {
      const n = Math.round(Number(size.getValue()));
      return {
        fontName: face.getValue(),
        fontSize: Number.isFinite(n) ? Math.max(6, Math.min(96, n)) : initial.fontSize,
        fontBold: bold.isChecked(),
        fontItalic: italic.isChecked(),
        fontUnderline: underline.isChecked(),
      };
    },
  };
}
