// A Label names the next control in Tab order that takes the focus (VB6's
// rule), so its `&x` becomes an access key for that control.

import { expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import type { Label } from "../../gui/toolkit.ts";
import type { ControlSpec } from "./form-model.ts";
import { pointLabels } from "./label-targets.ts";

function control(type: string, name: string, tabIndex: number, text?: string) {
  const kind = BUILTIN_CONTROLS.type(type);
  const props = { ...kind.defaultProps(name), ...(text === undefined ? {} : { text }) };
  const spec: ControlSpec = {
    id: `c_${name}`,
    type,
    name,
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    tabIndex,
    props,
    events: {},
  } as ControlSpec;
  return { spec, instance: kind.build("run", props) };
}

test("a Label's & names the next focusable control in Tab order", () => {
  const nameLabel = control("Label", "nameLabel", 0, "&Name:");
  const note = control("Label", "note", 1, "&Skipped");
  const nameText = control("Input", "nameText", 2);
  const phoneLabel = control("Label", "phoneLabel", 3, "&Phone:");
  pointLabels(BUILTIN_CONTROLS, [phoneLabel, nameText, note, nameLabel]);
  const semantics = (c: { instance: { widget: unknown } }) =>
    (c.instance.widget as Label).state.semantics;
  // Past the other Label (it takes no focus) to the Input.
  expect(semantics(nameLabel).accessTarget).toBe(nameText.instance.focusTarget().id);
  expect(semantics(nameLabel).accessKey).toBe("n");
  // The last one wraps round to the first focusable control.
  expect(semantics(phoneLabel).accessTarget).toBe(nameText.instance.focusTarget().id);
  // The caption keeps its & as code reads it.
  expect((nameLabel.instance.widget as Label).getText()).toBe("&Name:");
});
