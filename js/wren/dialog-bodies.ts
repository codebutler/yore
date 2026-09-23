// The widgets inside the Wren stdlib's richer dialogs (dialog-host.ts) — UI
// only: Dialog.show's icon + text, and Dialog.pickColor's and pickFont's
// pickers over the toolkit's own ColorPicker panel and the desktop's font
// faces.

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
} from "../../sdk/gui/toolkit.ts";
import { FONT_FAMILIES } from "../font-families.ts";
import type { FontValue } from "./stdlib/dialog.host.ts";

type UiEnvironment = ReturnType<Window["requireEnvironment"]>;

/** Dialog.show's body: the icon (when there is one) beside the message. */
export function messageBody(prompt: string, icon: string | null): Box {
  const text = new Label(prompt).preWrap().maxW(420);
  const row = new Box().flexRow().items("start").gap(12);
  if (icon) row.child(new Icon(icon).size(32).flexNone());
  return row.child(text);
}

/** Dialog.pickColor's body. `value()` is the colour last picked. */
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

/** Dialog.pickFont's body: face, size, and the three styles. */
export function fontBody(initial: FontValue): { body: Box; value: () => FontValue } {
  const face = new Select(FONT_FAMILIES.map((f) => ({ value: f.value, label: f.label })))
    .value(initial.name)
    .w(200);
  const size = new Input().value(String(initial.size)).w(70);
  const bold = new Checkbox("Bold", initial.bold);
  const italic = new Checkbox("Italic", initial.italic);
  const underline = new Checkbox("Underline", initial.underline);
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
        name: face.getValue(),
        size: Number.isFinite(n) ? Math.max(6, Math.min(96, n)) : initial.size,
        bold: bold.isChecked(),
        italic: italic.isChecked(),
        underline: underline.isChecked(),
      };
    },
  };
}
